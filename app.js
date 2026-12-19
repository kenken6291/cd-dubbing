/* ============================================================
 *  CDダビング工房 — app.js (v1.5.0)
 *  ・GAS URL未設定時はブラウザ内「モック動作モード」で全機能を試せます
 *  ・GAS URL設定時はそのまま本番稼働（Code.gsと同じAPI仕様）
 * ============================================================ */
(() => {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const LS = { settings: 'cdd_settings', token: 'cdd_token', mock: 'cdd_mock_db' };
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMock = () => !CFG.GAS_WEB_APP_URL;

  const state = {
    token: localStorage.getItem(LS.token) || '',
    user: null,
    projects: { mine: [], shared: [] },
    current: null,       // 編集中プロジェクト
    pendingOpenId: new URLSearchParams(location.search).get('p'),
    chat: []
  };

  /* ============================================================
   *  設定（ローカルストレージ）
   * ============================================================ */
  function loadSettings() {
    try { return JSON.parse(localStorage.getItem(LS.settings) || '{}'); } catch { return {}; }
  }
  function saveSettings(patch) {
    const s = Object.assign(loadSettings(), patch);
    localStorage.setItem(LS.settings, JSON.stringify(s));
    return s;
  }
  const settings = () => loadSettings();

  /* ============================================================
   *  UIヘルパー
   * ============================================================ */
  let toastTimer;
  function toast(msg, isErr = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.toggle('err', isErr);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), isErr ? 5000 : 2800);
  }
  function loading(on, text = '処理中…') {
    $('#loading').hidden = !on;
    $('#loadingText').textContent = text;
  }
  function showView(id) {
    ['authView', 'changePwView', 'mainView'].forEach(v => { $('#' + v).hidden = v !== id; });
  }
  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('コピーしました'); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove(); toast('コピーしました');
    }
  }

  /* ============================================================
   *  バックエンド呼び出し（GAS / モック）
   * ============================================================ */
  async function api(action, payload = {}) {
    const body = Object.assign({ action, token: state.token }, payload);
    let res;
    if (isMock()) {
      res = await Mock.handle(body);
    } else {
      const r = await fetch(CFG.GAS_WEB_APP_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // CORSプリフライト回避
        body: JSON.stringify(body),
        redirect: 'follow'
      });
      if (!r.ok) throw new Error('通信エラー (' + r.status + ')');
      res = await r.json();
    }
    if (!res.ok) {
      const msg = res.error || 'エラーが発生しました';
      if (msg.startsWith('AUTH:')) { forceLogout(msg.replace('AUTH: ', '')); }
      if (msg.startsWith('MUST_CHANGE:')) { setPwChangeMode(false); showView('changePwView'); }
      throw new Error(msg.replace(/^(AUTH|MUST_CHANGE):\s*/, ''));
    }
    return res;
  }

  /* ============================================================
   *  モックバックエンド（ブラウザ内DB）— Code.gs と同じ振る舞い
   * ============================================================ */
  const Mock = (() => {
    const load = () => { try { return JSON.parse(localStorage.getItem(LS.mock)) || null; } catch { return null; } };
    let db = load() || { users: [], sessions: [], projects: [], permissions: [] };
    const save = () => {
      try { localStorage.setItem(LS.mock, JSON.stringify(db)); }
      catch { throw new Error('ブラウザの保存容量を超えました。大きなファイルはDriveリンク登録をご利用ください'); }
    };
    const now = () => new Date().toISOString();
    const id = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    async function hash(pw, salt) {
      const text = salt + ':' + pw;
      if (window.crypto && crypto.subtle) {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return btoa(String.fromCharCode(...new Uint8Array(buf)));
      }
      let h = 0; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
      return 'x' + h;
    }
    const tempPw = () => {
      const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
      let s = ''; for (let i = 0; i < 9; i++) s += c[Math.floor(Math.random() * c.length)];
      return s + Math.floor(Math.random() * 10);
    };
    const mask = (e) => { const [a, b] = String(e).split('@'); return a.slice(0, 2) + '***@' + b; };
    const pub = (u) => ({ id: u.id, name: u.name, email: u.email });
    function auth(token, allowMust) {
      const s = db.sessions.find(x => x.token === token);
      if (!s) throw new Error('AUTH: ログインが必要です');
      const u = db.users.find(x => x.id === s.userId);
      if (!u) throw new Error('AUTH: 会員情報が見つかりません');
      if (!allowMust && u.mustChange) throw new Error('MUST_CHANGE: 新しいパスワードの設定が必要です');
      return u;
    }
    const canView = (p, uid) => p.ownerId === uid || (p.visibility === 'shared' && db.permissions.some(x => x.projectId === p.id && x.userId === uid));
    const owned = (pid, uid) => {
      const p = db.projects.find(x => x.id === pid);
      if (!p) throw new Error('データが見つかりません');
      if (p.ownerId !== uid) throw new Error('この操作は作成者のみ可能です');
      return p;
    };
    const uname = (uid) => (db.users.find(u => u.id === uid) || {}).name || '(退会済み)';
    const members = (pid) => db.permissions.filter(x => x.projectId === pid).map(x => {
      const u = db.users.find(y => y.id === x.userId) || {};
      return { userId: x.userId, name: u.name || '(退会済み)', emailMasked: u.email ? mask(u.email) : '', addedAt: x.addedAt };
    });
    const summary = (p) => ({
      id: p.id, title: p.title, ownerId: p.ownerId, ownerName: uname(p.ownerId), visibility: p.visibility,
      updatedAt: p.updatedAt, trackCount: (p.data.tracks || []).length, artist: p.data.artist || '', status: p.data.status || '',
      memberCount: db.permissions.filter(x => x.projectId === p.id).length
    });
    const full = (p, uid) => ({
      id: p.id, title: p.title, ownerId: p.ownerId, ownerName: uname(p.ownerId), isOwner: p.ownerId === uid,
      visibility: p.visibility, createdAt: p.createdAt, updatedAt: p.updatedAt, data: JSON.parse(JSON.stringify(p.data))
    });

    const A = {
      async ping() { return { message: 'pong (mock)' }; },
      async register(r) {
        const email = String(r.email || '').trim().toLowerCase(); const name = String(r.name || '').trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('メールアドレスの形式が正しくありません');
        if (!name) throw new Error('お名前を入力してください');
        const a = r.agreed || {};
        if (!(a.copyright && a.selfResponsibility && a.disclaimer && a.parties)) throw new Error('すべての注意事項に同意してください');
        if (db.users.some(u => u.email === email)) throw new Error('このメールアドレスは既に登録されています');
        const t = tempPw(); const salt = id('s');
        db.users.push({ id: id('U'), email, name, salt, hash: await hash(t, salt), mustChange: true, createdAt: now(), failCount: 0 });
        save();
        return { tempPassword: t, mailed: false };
      },
      async login(r) {
        const email = String(r.email || '').trim().toLowerCase();
        const u = db.users.find(x => x.email === email);
        if (!u) throw new Error('メールアドレスまたはパスワードが違います');
        if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) throw new Error('一時ロック中です。15分ほどお待ちください');
        if (await hash(r.password || '', u.salt) !== u.hash) {
          u.failCount = (u.failCount || 0) + 1;
          if (u.failCount >= 5) u.lockedUntil = new Date(Date.now() + 15 * 60000).toISOString();
          save();
          throw new Error(`メールアドレスまたはパスワードが違います（残り${Math.max(0, 5 - u.failCount)}回）`);
        }
        u.failCount = 0; u.lockedUntil = ''; u.lastLogin = now();
        const token = id('T') + id('T');
        db.sessions.push({ token, userId: u.id, createdAt: now() });
        save();
        return { token, user: pub(u), mustChange: !!u.mustChange };
      },
      async logout(r) { db.sessions = db.sessions.filter(s => s.token !== r.token); save(); return {}; },
      async me(r) { const u = auth(r.token, true); return { user: pub(u), mustChange: !!u.mustChange }; },
      async changePassword(r) {
        const u = auth(r.token, true); const np = String(r.newPassword || '');
        if (np.length < 8 || !/[A-Za-z]/.test(np) || !/[0-9]/.test(np)) throw new Error('パスワードは英字と数字を含む8文字以上にしてください');
        if (await hash(r.oldPassword || '', u.salt) !== u.hash) throw new Error('現在の（仮）パスワードが違います');
        u.salt = id('s'); u.hash = await hash(np, u.salt); u.mustChange = false; save();
        return { message: 'パスワードを変更しました' };
      },
      async resetPassword(r) {
        const email = String(r.email || '').trim().toLowerCase();
        const u = db.users.find(x => x.email === email);
        const generic = { message: '登録情報が一致した場合、新しい仮パスワードを発行しました' };
        if (!u || u.name.trim() !== String(r.name || '').trim()) return generic;
        const t = tempPw(); u.salt = id('s'); u.hash = await hash(t, u.salt); u.mustChange = true; u.failCount = 0; u.lockedUntil = '';
        save();
        return Object.assign({ tempPassword: t, mailed: false }, generic);
      },
      async searchUsers(r) {
        const me = auth(r.token); const q = String(r.q || '').trim().toLowerCase();
        if (q.length < 2) return { users: [] };
        return {
          users: db.users.filter(u => u.id !== me.id && (u.id.toLowerCase() === q || u.email === q || u.name.toLowerCase().includes(q)))
            .slice(0, 20).map(u => ({ id: u.id, name: u.name, emailMasked: mask(u.email) }))
        };
      },
      async listProjects(r) {
        const me = auth(r.token);
        const sharedIds = db.permissions.filter(x => x.userId === me.id).map(x => x.projectId);
        return {
          mine: db.projects.filter(p => p.ownerId === me.id).map(summary),
          shared: db.projects.filter(p => p.ownerId !== me.id && p.visibility === 'shared' && sharedIds.includes(p.id)).map(summary)
        };
      },
      async getProject(r) {
        const me = auth(r.token); const p = db.projects.find(x => x.id === r.id);
        if (!p) throw new Error('データが見つかりません');
        if (!canView(p, me.id)) throw new Error('このデータを閲覧する権限がありません（非公開または未許可）');
        return { project: full(p, me.id) };
      },
      async saveProject(r) {
        const me = auth(r.token); const input = r.project || {};
        const data = input.data || {}; const title = String(input.title || '無題のCD').slice(0, 120);
        if (input.id) {
          const p = owned(input.id, me.id);
          Object.assign(p, { title, data, updatedAt: now() }); save();
          return { project: full(p, me.id) };
        }
        const p = { id: id('P'), ownerId: me.id, title, data, visibility: 'private', createdAt: now(), updatedAt: now() };
        db.projects.push(p); save();
        return { project: full(p, me.id) };
      },
      async deleteProject(r) {
        const me = auth(r.token); owned(r.id, me.id);
        db.projects = db.projects.filter(p => p.id !== r.id);
        db.permissions = db.permissions.filter(p => p.projectId !== r.id); save();
        return {};
      },
      async setVisibility(r) {
        const me = auth(r.token); const p = owned(r.id, me.id);
        p.visibility = r.visibility === 'shared' ? 'shared' : 'private'; p.updatedAt = now(); save();
        return { visibility: p.visibility };
      },
      async listPermissions(r) {
        const me = auth(r.token); const p = owned(r.projectId, me.id);
        return { visibility: p.visibility, members: members(r.projectId) };
      },
      async addMember(r) {
        const me = auth(r.token); owned(r.projectId, me.id);
        if (!db.users.some(u => u.id === r.userId)) throw new Error('会員が見つかりません');
        if (!db.permissions.some(x => x.projectId === r.projectId && x.userId === r.userId)) {
          db.permissions.push({ projectId: r.projectId, userId: r.userId, addedAt: now() }); save();
        }
        return { members: members(r.projectId) };
      },
      async removeMember(r) {
        const me = auth(r.token); owned(r.projectId, me.id);
        db.permissions = db.permissions.filter(x => !(x.projectId === r.projectId && x.userId === r.userId)); save();
        return { members: members(r.projectId) };
      },
      async uploadFile(r) {
        const me = auth(r.token); owned(r.projectId, me.id);
        const sizeMB = (r.base64.length * 0.75) / 1048576;
        let url;
        if (sizeMB <= 2) url = `data:${r.mimeType};base64,${r.base64}`;
        else {
          const bin = atob(r.base64); const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          url = URL.createObjectURL(new Blob([arr], { type: r.mimeType }));
          toast('モックでは2MB超のファイルはこの画面を閉じるまでの一時保存です');
        }
        return { file: { fileId: id('F'), name: r.name, mimeType: r.mimeType, url, kind: r.kind, mock: true } };
      },
      async listLabels(r) {
        const me = auth(r.token);
        const labels = [];
        db.projects.forEach(p => {
          const mine = p.ownerId === me.id;
          if (!mine && !canView(p, me.id)) return;
          (p.data.labelFiles || []).forEach(f => labels.push(Object.assign({ projectId: p.id, projectTitle: p.title, isMine: mine, ownerName: uname(p.ownerId) }, f)));
        });
        labels.sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
        return { labels };
      },
      async geminiStatus() { return { configuredKeys: [] }; },
      async gemini() { throw new Error('モック動作中はGAS経由のAIは使えません（設定でAPIキーを入力してください）'); }
    };

    return {
      async handle(body) {
        db = load() || db;
        try {
          const fn = A[body.action];
          if (!fn) throw new Error('不明な操作です: ' + body.action);
          return Object.assign({ ok: true, version: 'mock' }, await fn(body));
        } catch (e) { return { ok: false, error: e.message }; }
      },
      clear() { localStorage.removeItem(LS.mock); db = { users: [], sessions: [], projects: [], permissions: [] }; }
    };
  })();

  /* ============================================================
   *  Gemini（モデル選択・思考レベル・APIキー自動フォールバック）
   * ============================================================ */
  const SYSTEM_BASE =
    'あなたは「CDダビング工房」のサポート係です。家族やシニアにもわかるよう、やさしく短めの日本語で答えます。' +
    'CDのダビングは私的利用の範囲に限ること、著作権・原盤権を守ることを前提に助言し、違法コピー・販売・無断配布の手助けはしません。';

  const MODE_PROMPTS = {
    auto: '',
    hydrogen: '日常のちょっとした相談として、要点を3〜5行で簡潔に答えてください。',
    neon: '理由や比較を含めて丁寧に分析し、見出しと箇条書きで整理してください。',
    carbon: '複雑な作業は手順に分解し、番号付きで具体的に示してください。必要ならJSONや表も使ってください。'
  };

  // task: 'chat'（日常） / 'analysis'（分析） / 'complex'（複雑作業）
  function resolveModel(task = 'chat') {
    const mode = $('#modelSelect').value || 'auto';
    const M = CFG.MODELS || {};
    if (mode === 'auto') {
      const pick = task === 'analysis' ? 'neon' : task === 'complex' ? 'carbon' : 'hydrogen';
      return { mode: pick, model: (M[pick] || M.auto).model, autoFrom: 'auto' };
    }
    return { mode, model: (M[mode] || M.auto).model };
  }

  function getLocalKeys() {
    const s = settings();
    return [s.key1 || CFG.GEMINI_API_KEY_1, s.key2 || CFG.GEMINI_API_KEY_2, s.key3 || CFG.GEMINI_API_KEY_3].map(k => (k || '').trim());
  }

  function getRoute() {
    const r = settings().route || CFG.GEMINI_ROUTE || 'auto';
    if (r === 'gas') return isMock() ? 'direct' : 'gas';
    if (r === 'direct') return 'direct';
    if (getLocalKeys().some(Boolean)) return 'direct';
    return isMock() ? 'direct' : 'gas';
  }

  function setKeyStatus(text, cls = 'on') {
    const el = $('#keyStatus');
    el.textContent = text;
    el.className = 'key-status ' + cls;
  }

  const RETRY_CODES = [401, 403, 429, 500, 502, 503, 504];

  async function geminiDirect(model, body, fallbackModel) {
    const keys = getLocalKeys();
    if (!keys.some(Boolean)) throw new Error('APIキーが未設定です。⚙️設定から GEMINI_API_KEY を入力してください');
    const models = [model]; if (fallbackModel && fallbackModel !== model) models.push(fallbackModel);
    const tried = [];
    for (const m of models) {
      let b = body;
      for (let i = 0; i < keys.length; i++) {
        if (!keys[i]) continue;
        setKeyStatus(`🔑 キー${i + 1}で接続中…`, 'warn');
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(keys[i])}`;
        let r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
        if (r.status === 400 && b.generationConfig?.thinkingConfig) {
          const t = await r.clone().text();
          if (/thinking/i.test(t)) { // 思考設定非対応モデル → 外して再試行
            b = JSON.parse(JSON.stringify(b)); delete b.generationConfig.thinkingConfig;
            r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
          }
        }
        if (r.ok) return { data: await r.json(), keyIndex: i + 1, model: m, tried };
        tried.push({ key: i + 1, model: m, code: r.status });
        if (r.status === 404) break;
        if (RETRY_CODES.includes(r.status)) continue;
        const errText = await r.text();
        throw new Error(`Gemini APIエラー(${r.status}): ${errText.slice(0, 200)}`);
      }
    }
    throw new Error('すべてのAPIキー/モデルで失敗しました: ' + tried.map(t => `キー${t.key}/${t.model}:${t.code}`).join(', '));
  }

  async function geminiRaw(model, body, fallbackModel) {
    const route = getRoute();
    let res;
    try {
      res = route === 'gas'
        ? await api('gemini', { model, body, fallbackModel })
        : await geminiDirect(model, body, fallbackModel);
    } catch (e) {
      setKeyStatus('🔑 エラー', 'err');
      throw e;
    }
    const fb = res.tried && res.tried.length ? '（切替済）' : '';
    setKeyStatus(`🔑 キー${res.keyIndex}で稼働中${fb}・${route === 'gas' ? 'GAS経由' : '直接'}`, res.tried?.length ? 'warn' : 'on');
    return res;
  }

  /** テキスト生成。history: [{role:'user'|'model', text}] */
  async function askGemini({ prompt, system = '', task = 'chat', history = [], json = false }) {
    const { mode, model } = resolveModel(task);
    const level = $('#thinkingSelect').value || 'medium';
    const contents = history.map(h => ({ role: h.role, parts: [{ text: h.text }] }));
    contents.push({ role: 'user', parts: [{ text: prompt }] });
    const body = {
      systemInstruction: { parts: [{ text: [SYSTEM_BASE, MODE_PROMPTS[mode] || '', system].filter(Boolean).join('\n') }] },
      contents,
      generationConfig: {
        temperature: mode === 'carbon' ? 0.4 : 0.8,
        thinkingConfig: { thinkingLevel: level }
      }
    };
    if (json) body.generationConfig.responseMimeType = 'application/json';
    const res = await geminiRaw(model, body, CFG.FALLBACK_MODEL);
    const parts = res.data?.candidates?.[0]?.content?.parts || [];
    const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
    if (!text) throw new Error('AIから回答が得られませんでした');
    return text;
  }

  /* ============================================================
   *  ナレーション用メタ発言フィルタ
   * ============================================================ */
  const META_LINE_PATTERNS = [
    /^(はい|ええ|もちろん)[、,。！!\s]*(です)?[。！!]?$/,
    /(承知|了解|かしこまり|わかり)(いた)?し?まし(た|て)/,
    /以下(の|に)(文章|文|テキスト|内容|原稿|ナレーション)/,
    /読み上げ(ます|ますね|てください|させていただきます|いたします|用)/,
    /(ナレーション|原稿|読み上げ)(案|文|テキスト)?(を|は)?(作成|用意|お届け)/,
    /^(ナレーション|原稿|本文|テキスト)\s*[:：]\s*$/,
    /^#+\s/, /^[-*=]{3,}$/,
    /(いかがでしょうか|ご確認ください|お役に立て)/
  ];
  function cleanNarration(raw) {
    let t = String(raw || '').replace(/\r/g, '');
    t = t.replace(/```[\s\S]*?```/g, m => m.replace(/```\w*/g, ''));
    t = t.replace(/\*\*|__|[*#>`]/g, '');
    t = t.replace(/^(ナレーション|原稿|本文)\s*[:：]\s*/gm, '');
    t = t.replace(/[（(][^）)]*(声|トーン|間|ゆっくり|明るく|BGM|効果音|SE)[^）)]*[）)]/g, ''); // 演出指示
    let lines = t.split('\n').map(s => s.trim());
    lines = lines.filter(l => l && !META_LINE_PATTERNS.some(re => re.test(l)));
    t = lines.join('\n');
    // 行内の前置き（「はい、承知しました。」など）を先頭から除去
    t = t.replace(/^(はい[、,]?\s*)?(承知(いた)?しました|かしこまりました|了解(いた)?しました|わかりました)[。！!、]?\s*/, '');
    t = t.replace(/^「([\s\S]*)」$/, '$1');
    return t.trim();
  }

  /* ============================================================
   *  Gemini TTS（失敗時はブラウザ読み上げにフォールバック）
   * ============================================================ */
  let currentAudio = null;
  function stopSpeaking() {
    if (currentAudio) { currentAudio.pause(); currentAudio = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
    speakQueueToken++;
  }
  let speakQueueToken = 0;

  function pcmToWav(b64, sampleRate = 24000) {
    const bin = atob(b64); const len = bin.length;
    const buf = new ArrayBuffer(44 + len); const v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + len, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, len, true);
    const u8 = new Uint8Array(buf, 44); for (let i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([buf], { type: 'audio/wav' });
  }

  function splitForTTS(text, max = 600) {
    const sentences = text.split(/(?<=[。！？!?\n])/);
    const out = []; let cur = '';
    for (const s of sentences) {
      if ((cur + s).length > max && cur) { out.push(cur); cur = ''; }
      cur += s;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }

  function browserSpeak(text) {
    return new Promise((resolve) => {
      if (!window.speechSynthesis) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ja-JP'; u.rate = 0.95;
      u.onend = resolve; u.onerror = resolve;
      speechSynthesis.speak(u);
    });
  }

  async function geminiTTSChunk(text) {
    const voice = settings().voice || CFG.TTS_DEFAULT_VOICE || 'Kore';
    const body = {
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    };
    const res = await geminiRaw(CFG.TTS_MODEL, body, CFG.TTS_FALLBACK_MODEL);
    const part = (res.data?.candidates?.[0]?.content?.parts || []).find(p => p.inlineData);
    if (!part) throw new Error('音声データが返りませんでした');
    const rate = Number((part.inlineData.mimeType.match(/rate=(\d+)/) || [])[1] || 24000);
    return URL.createObjectURL(pcmToWav(part.inlineData.data, rate));
  }

  async function speak(rawText) {
    stopSpeaking();
    const text = cleanNarration(rawText);
    if (!text) return toast('読み上げる文章がありません', true);
    const token = ++speakQueueToken;
    const chunks = splitForTTS(text);
    if ((settings().ttsEngine || 'gemini') === 'browser') {
      for (const c of chunks) { if (token !== speakQueueToken) return; await browserSpeak(c); }
      return;
    }
    toast('🔊 音声を作成しています…');
    // 先読みしながら順番に再生
    let next = geminiTTSChunk(chunks[0]).catch(e => e);
    for (let i = 0; i < chunks.length; i++) {
      const urlOrErr = await next;
      if (token !== speakQueueToken) return;
      if (i + 1 < chunks.length) next = geminiTTSChunk(chunks[i + 1]).catch(e => e);
      if (urlOrErr instanceof Error) {
        if (i === 0) toast('Gemini TTSが使えないため、ブラウザの声で読み上げます');
        await browserSpeak(chunks[i]);
        continue;
      }
      await new Promise((resolve) => {
        currentAudio = new Audio(urlOrErr);
        currentAudio.onended = resolve; currentAudio.onerror = resolve;
        currentAudio.play().catch(resolve);
      });
    }
  }

  /* ============================================================
   *  音声入力（Web Speech API）— 間が空いても途切れない
   * ============================================================ */
  const Voice = (() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec = null, active = false, target = null, btn = null;
    let base = '', committed = '', silenceTimer = null;
    const SILENCE_MS = (CFG.SPEECH_SILENCE_SECONDS || 8) * 1000;

    function render(interim = '') {
      if (!target) return;
      const sep = base && !/[\s\n]$/.test(base) ? '\n' : '';
      target.value = base + (committed || interim ? sep : '') + committed + interim;
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function armSilence() {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => { if (active) { stop(); toast(`${CFG.SPEECH_SILENCE_SECONDS || 8}秒間お話がなかったので区切りました`); } }, SILENCE_MS);
    }
    function start(el, button) {
      if (!SR) return toast('このブラウザは音声入力に対応していません（Chrome / Edge / Safariをお使いください）', true);
      if (active) stop();
      target = el; btn = button; base = el.value; committed = ''; active = true;
      rec = new SR();
      rec.lang = 'ja-JP';
      rec.continuous = true;        // 連続認識
      rec.interimResults = true;    // 途中経過も表示
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) committed += r[0].transcript.trim() + (/[。？！?!]$/.test(r[0].transcript.trim()) ? '' : '、');
          else interim += r[0].transcript;
        }
        render(interim);
        armSilence();
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          toast('マイクの使用が許可されていません。ブラウザの設定をご確認ください', true); stop();
        }
        // 'no-speech' / 'aborted' / 'network' は onend で自動再開
      };
      rec.onend = () => {
        if (active) { // ブラウザ側で切れても、停止を押すまで自動で再開
          try { rec.start(); } catch { setTimeout(() => { if (active) try { rec.start(); } catch {} }, 300); }
        }
      };
      try { rec.start(); } catch {}
      btn && btn.classList.add('recording');
      $('#micIndicator').hidden = false;
      armSilence();
    }
    function stop() {
      active = false; clearTimeout(silenceTimer);
      if (rec) { try { rec.stop(); } catch {} }
      committed = committed.replace(/、$/, '。');
      render('');
      btn && btn.classList.remove('recording');
      $('#micIndicator').hidden = true;
    }
    return { start, stop, isActive: () => active, target: () => target };
  })();

  function bindMicButtons(root = document) {
    $$('.mic-btn', root).forEach(b => {
      if (b.dataset.bound) return; b.dataset.bound = '1';
      b.addEventListener('click', () => {
        const el = b.dataset.micEl ? $('#' + b.dataset.micEl) : $(`[name="${b.dataset.mic}"]`, $('#projectForm'));
        if (Voice.isActive() && Voice.target() === el) Voice.stop();
        else Voice.start(el, b);
      });
    });
  }

  /* ============================================================
   *  パスワード表示切替
   * ============================================================ */
  document.addEventListener('click', (e) => {
    const eye = e.target.closest('.pw-eye');
    if (!eye) return;
    const input = eye.parentElement.querySelector('input');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.classList.toggle('showing', show);
    eye.textContent = show ? '🙈' : '👁️';
  });

  /* ============================================================
   *  認証
   * ============================================================ */
  function setAuthTab(name) {
    $$('[data-auth-tab]').forEach(t => t.classList.toggle('active', t.dataset.authTab === name));
    $$('.auth-pane').forEach(p => { p.hidden = p.dataset.pane !== name; });
  }
  $$('[data-auth-tab]').forEach(t => t.addEventListener('click', () => setAuthTab(t.dataset.authTab)));

  // 同意チェック → 登録ボタン有効化
  const regForm = $('#registerForm');
  const agreeNames = ['copyright', 'selfResponsibility', 'disclaimer', 'parties'];
  regForm.addEventListener('change', () => {
    $('#registerBtn').disabled = !agreeNames.every(n => regForm[n].checked);
  });

  function showTempPw(pw) {
    $('#tempPwText').textContent = pw;
    $('#tempPwBox').hidden = false;
  }
  $('#copyTempPw').addEventListener('click', () => copyText($('#tempPwText').textContent));

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = regForm;
    const agreed = Object.fromEntries(agreeNames.map(n => [n, f[n].checked]));
    loading(true, '登録しています…');
    try {
      const r = await api('register', { name: f.name.value, email: f.email.value, agreed });
      showTempPw(r.tempPassword);
      toast(r.mailed ? '仮パスワードをメールでもお送りしました' : '仮パスワードを控えてからログインしてください');
      $('#loginForm').email.value = f.email.value;
      setAuthTab('login');
      f.reset(); $('#registerBtn').disabled = true;
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    loading(true, 'ログインしています…');
    try {
      const r = await api('login', { email: f.email.value, password: f.password.value });
      state.token = r.token; localStorage.setItem(LS.token, r.token);
      state.user = r.user;
      f.password.value = '';
      $('#tempPwBox').hidden = true;
      afterLogin(r.mustChange);
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  $('#forgotForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    loading(true, '確認しています…');
    try {
      const r = await api('resetPassword', { email: f.email.value, name: f.name.value });
      if (r.tempPassword) showTempPw(r.tempPassword);
      toast(r.message);
      $('#loginForm').email.value = f.email.value;
      setAuthTab('login');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  $('#changePwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.newPassword.value !== f.newPassword2.value) return toast('新しいパスワードが一致しません', true);
    const np = f.newPassword.value;
    if (np.length < 8 || !/[A-Za-z]/.test(np) || !/[0-9]/.test(np)) return toast('パスワードは英字と数字を含む8文字以上にしてください', true);
    if (np === f.oldPassword.value) return toast(pwChangeVoluntary ? '現在と別のパスワードにしてください' : '仮パスワードとは別のパスワードにしてください', true);
    loading(true, '変更しています…');
    try {
      await api('changePassword', { oldPassword: f.oldPassword.value, newPassword: np });
      f.reset();
      if (pwChangeVoluntary) {
        setPwChangeMode(false);
        showView('mainView');
        toast('パスワードを変更しました。次回から新しいパスワードでログインしてください');
      } else {
        toast('パスワードを変更しました。ようこそ！');
        afterLogin(false);
      }
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  /* ---- 任意のパスワード変更（ログイン中いつでも） ---- */
  let pwChangeVoluntary = false;
  function setPwChangeMode(voluntary) {
    pwChangeVoluntary = voluntary;
    $('#changePwTitle').textContent = voluntary ? '🔑 パスワードの変更' : '🔐 新しいパスワードを設定してください';
    $('#changePwHint').textContent = voluntary
      ? '現在のパスワードと、新しいパスワード（英字と数字を含む8文字以上）を入力してください。'
      : '仮パスワードのままではご利用いただけません。英字と数字を含む8文字以上で設定してください。';
    $('#changePwOldLabel').textContent = voluntary ? '現在のパスワード' : '現在の（仮）パスワード';
    $('#changePwSubmit').textContent = voluntary ? 'パスワードを変更する' : 'パスワードを変更してはじめる';
    $('#changePwCancel').hidden = !voluntary;
  }
  $('#changePwBtn').addEventListener('click', () => {
    if (!state.token) return;
    $('#changePwForm').reset();
    setPwChangeMode(true);
    showView('changePwView');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => $('#changePwForm').oldPassword.focus(), 50);
  });
  $('#changePwCancel').addEventListener('click', () => {
    $('#changePwForm').reset();
    setPwChangeMode(false);
    showView('mainView');
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('logout'); } catch {}
    forceLogout('ログアウトしました');
  });

  function forceLogout(msg) {
    state.token = ''; state.user = null; state.current = null;
    setPwChangeMode(false);
    localStorage.removeItem(LS.token);
    $('#userBox').hidden = true;
    showView('authView'); setAuthTab('login');
    if (msg) toast(msg);
  }

  async function afterLogin(mustChange) {
    $('#userBox').hidden = false;
    $('#userName').textContent = (state.user?.name || '') + ' さん';
    if (mustChange) { setPwChangeMode(false); showView('changePwView'); return; }
    showView('mainView');
    await refreshProjects();
    if (state.pendingOpenId) {
      const id = state.pendingOpenId; state.pendingOpenId = null;
      history.replaceState(null, '', location.pathname);
      openProject(id);
    }
  }

  /* ============================================================
   *  メインタブ
   * ============================================================ */
  function setMainTab(name) {
    $$('[data-main-tab]').forEach(t => t.classList.toggle('active', t.dataset.mainTab === name));
    $$('[data-main-pane]').forEach(p => { p.hidden = p.dataset.mainPane !== name; });
    if (name === 'sharing') renderSharingTable();
    if (name === 'cdcopy') CD.refreshTarget();
    if (name === 'label') Label.open();
  }
  $$('[data-main-tab]').forEach(t => t.addEventListener('click', () => setMainTab(t.dataset.mainTab)));

  /* ============================================================
   *  プロジェクト一覧
   * ============================================================ */
  async function refreshProjects() {
    try {
      const r = await api('listProjects');
      state.projects = { mine: r.mine || [], shared: r.shared || [] };
      renderLists();
    } catch (err) { toast(err.message, true); }
  }

  function renderLists() {
    const item = (p, shared) => `
      <li data-id="${esc(p.id)}" class="${state.current?.id === p.id ? 'active' : ''}">
        <span class="t">💿 ${esc(p.title)}</span>
        <span class="m">${shared ? '👤 ' + esc(p.ownerName) + '　' : (p.visibility === 'shared' ? '🌐 公開中(' + p.memberCount + '人)　' : '🔒 非公開　')}
        ${p.trackCount}曲・${esc(p.status || '下書き')}</span>
      </li>`;
    $('#myList').innerHTML = state.projects.mine.map(p => item(p, false)).join('') || '<li class="none">まだありません</li>';
    $('#sharedList').innerHTML = state.projects.shared.map(p => item(p, true)).join('') || '<li class="none">共有されたCDはありません</li>';
    $$('.proj-list li[data-id]').forEach(li => li.addEventListener('click', () => openProject(li.dataset.id)));
  }

  /* ============================================================
   *  プロジェクト編集
   * ============================================================ */
  const form = $('#projectForm');
  const emptyData = () => ({
    artist: '', copies: 1, status: '下書き', tracks: [{ title: '', artist: '', time: '' }],
    labelMemo: '', jacketUrl: '', audioFiles: [], videos: [], notes: '', narration: ''
  });

  $('#newProjectBtn').addEventListener('click', () => {
    setMainTab('projects');
    state.current = { id: null, title: '', isOwner: true, visibility: 'private', ownerName: state.user?.name, data: emptyData() };
    renderEditor();
    form.title.focus();
  });

  async function openProject(id) {
    setMainTab('projects');
    loading(true, '読み込み中…');
    try {
      const r = await api('getProject', { id });
      state.current = r.project;
      state.current.data = Object.assign(emptyData(), r.project.data || {});
      renderEditor();
      renderLists();
      if (state.current.isOwner) loadMembers();
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  }

  function renderEditor() {
    const p = state.current;
    $('#editorEmpty').hidden = !!p; form.hidden = !p;
    if (!p) return;
    const d = p.data;
    form.classList.toggle('readonly', !p.isOwner);
    form.title.value = p.title || '';
    form.artist.value = d.artist || '';
    form.copies.value = d.copies || 1;
    form.status.value = d.status || '下書き';
    form.labelMemo.value = d.labelMemo || '';
    form.jacketUrl.value = d.jacketUrl || '';
    form.notes.value = d.notes || '';
    form.narration.value = d.narration || '';
    $('#ownerLine').textContent = p.isOwner
      ? (p.id ? `作成：${fmtDate(p.createdAt)}　更新：${fmtDate(p.updatedAt)}` : '新規作成中（保存すると「非公開」で登録されます）')
      : `👤 ${p.ownerName} さんから共有されたCDです（閲覧のみ）`;
    renderVisibility();
    renderTracks(); renderJacket(); renderAudio(); renderVideos();
    $('#aiResult').hidden = true;
    if (!p.id) $('#memberBody').innerHTML = '<tr><td colspan="4" class="hint">保存後に公開先を設定できます</td></tr>';
    bindMicButtons(form);
  }

  function renderVisibility() {
    const shared = state.current?.visibility === 'shared';
    $('#visSwitch').setAttribute('aria-checked', String(shared));
    $('#visLabel').textContent = shared ? '限定公開中（指定メンバーのみ）' : '非公開（自分だけ）';
    const b = $('#visBadge');
    b.textContent = shared ? '🌐 限定公開' : '🔒 非公開';
    b.className = 'badge ' + (shared ? 'badge-shared' : 'badge-private');
  }

  function collectForm() {
    const p = state.current;
    p.title = form.title.value.trim() || '無題のCD';
    Object.assign(p.data, {
      title: p.title,
      artist: form.artist.value.trim(),
      copies: Math.max(1, Number(form.copies.value) || 1),
      status: form.status.value,
      labelMemo: form.labelMemo.value,
      jacketUrl: form.jacketUrl.value.trim(),
      notes: form.notes.value,
      narration: form.narration.value
    });
    readTracks();
    return p;
  }

  async function saveCurrent(silent = false) {
    const p = collectForm();
    if (!silent) loading(true, '保存しています…');
    try {
      const r = await api('saveProject', { project: { id: p.id, title: p.title, data: p.data } });
      const wasNew = !p.id;
      state.current = Object.assign(r.project, { data: Object.assign(emptyData(), r.project.data) });
      if (!silent) toast(wasNew ? '保存しました（非公開で登録されました）' : '保存しました');
      renderEditor();
      await refreshProjects();
      if (wasNew) loadMembers();
      return true;
    } catch (err) { toast(err.message, true); return false; }
    finally { if (!silent) loading(false); }
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); saveCurrent(); });

  $('#deleteBtn').addEventListener('click', async () => {
    const p = state.current;
    if (!p?.id) { state.current = null; renderEditor(); return; }
    if (!confirm(`「${p.title}」を削除します。よろしいですか？（元に戻せません）`)) return;
    loading(true, '削除しています…');
    try {
      await api('deleteProject', { id: p.id });
      state.current = null; renderEditor(); await refreshProjects(); toast('削除しました');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  /* ---------- 曲目 ---------- */
  function readTracks() {
    state.current.data.tracks = $$('#trackBody tr').map(tr => ({
      title: $('[data-f=title]', tr).value.trim(),
      artist: $('[data-f=artist]', tr).value.trim(),
      time: $('[data-f=time]', tr).value.trim()
    }));
  }
  function toSec(t) {
    const m = String(t || '').match(/^(\d+):(\d{1,2})$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
  }
  function updateTotal() {
    const sec = $$('#trackBody [data-f=time]').reduce((a, el) => a + toSec(el.value.trim()), 0);
    const over = sec > 80 * 60;
    $('#totalTime').textContent = `合計 ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}${over ? '（⚠️ CD-R 80分を超えています）' : ' / 80:00'}`;
    $('#totalTime').style.color = over ? 'var(--danger)' : '';
  }
  function renderTracks() {
    const tracks = state.current.data.tracks || [];
    $('#trackBody').innerHTML = tracks.map((t, i) => `
      <tr>
        <td>${i + 1}</td>
        <td><input type="text" data-f="title" value="${esc(t.title)}" placeholder="曲名"></td>
        <td><input type="text" data-f="artist" value="${esc(t.artist)}" placeholder="アーティスト"></td>
        <td><input type="text" data-f="time" value="${esc(t.time)}" placeholder="3:45" inputmode="numeric"></td>
        <td class="owner-only">
          <button type="button" class="mini" data-act="up" data-i="${i}" title="上へ">▲</button>
          <button type="button" class="mini" data-act="down" data-i="${i}" title="下へ">▼</button>
          <button type="button" class="mini" data-act="del" data-i="${i}" title="削除">✕</button>
        </td>
      </tr>`).join('');
    updateTotal();
  }
  $('#trackBody').addEventListener('input', (e) => { if (e.target.dataset.f === 'time') updateTotal(); });
  $('#trackBody').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    readTracks();
    const t = state.current.data.tracks; const i = Number(b.dataset.i);
    if (b.dataset.act === 'up' && i > 0) [t[i - 1], t[i]] = [t[i], t[i - 1]];
    if (b.dataset.act === 'down' && i < t.length - 1) [t[i + 1], t[i]] = [t[i], t[i + 1]];
    if (b.dataset.act === 'del') t.splice(i, 1);
    renderTracks();
  });
  $('#addTrackBtn').addEventListener('click', () => {
    readTracks();
    state.current.data.tracks.push({ title: '', artist: form.artist.value || '', time: '' });
    renderTracks();
    const rows = $$('#trackBody tr'); $('[data-f=title]', rows[rows.length - 1]).focus();
  });

  /* ---------- メディアURL解析 ---------- */
  function driveId(url) {
    const m = String(url).match(/\/file\/d\/([\w-]{10,})/) || String(url).match(/[?&]id=([\w-]{10,})/);
    return m ? m[1] : null;
  }
  function youtubeId(url) {
    const m = String(url).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/);
    return m ? m[1] : null;
  }
  function mediaEmbed(url, kind = 'video') {
    if (!url) return '';
    const u = esc(url);
    if (/^(data:|blob:)/.test(url)) {
      return kind === 'audio' ? `<audio controls src="${u}"></audio>` : `<video controls src="${u}"></video>`;
    }
    const yt = youtubeId(url);
    if (yt) return `<iframe src="https://www.youtube.com/embed/${yt}" allowfullscreen loading="lazy"></iframe>`;
    const dId = driveId(url);
    if (dId) {
      return kind === 'audio'
        ? `<iframe src="https://drive.google.com/file/d/${dId}/preview" style="width:100%;max-width:360px;height:60px;border:0" loading="lazy"></iframe>`
        : `<iframe src="https://drive.google.com/file/d/${dId}/preview" allow="autoplay" allowfullscreen loading="lazy"></iframe>`;
    }
    if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) return `<video controls src="${u}"></video>`;
    if (/\.(mp3|wav|m4a|ogg|flac)(\?|$)/i.test(url)) return `<audio controls src="${u}"></audio>`;
    return `<a href="${u}" target="_blank" rel="noopener">リンクを開く ↗</a>`;
  }
  function imageSrc(url) {
    const dId = driveId(url);
    return dId ? `https://drive.google.com/thumbnail?id=${dId}&sz=w600` : url;
  }

  /* ---------- ジャケット ---------- */
  function renderJacket() {
    const url = form.jacketUrl.value.trim();
    const img = $('#jacketPreview');
    img.hidden = !url;
    if (url) { img.src = imageSrc(url); img.onerror = () => { img.hidden = true; }; }
  }
  form.jacketUrl.addEventListener('change', renderJacket);

  /* ---------- 音声 ---------- */
  function renderAudio() {
    const list = state.current.data.audioFiles || [];
    $('#audioList').innerHTML = list.map((a, i) => `
      <li>
        <span class="name">🎵 ${esc(a.name)}</span>
        ${mediaEmbed(a.url, 'audio')}
        ${/^(data:|blob:)/.test(a.url) ? '' : `<a href="${esc(a.url)}" target="_blank" rel="noopener">Driveで開く ↗</a>`}
        <button type="button" class="mini owner-only" data-del-audio="${i}">✕</button>
      </li>`).join('') || '<li class="hint">まだ登録されていません</li>';
  }
  $('#audioList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del-audio]'); if (!b) return;
    state.current.data.audioFiles.splice(Number(b.dataset.delAudio), 1); renderAudio();
  });
  $('#addAudioLinkBtn').addEventListener('click', () => {
    const url = $('#audioLinkUrl').value.trim(); if (!url) return toast('Driveの共有リンクを入力してください', true);
    state.current.data.audioFiles.push({ name: $('#audioLinkName').value.trim() || '音源', url, source: 'link' });
    $('#audioLinkUrl').value = ''; $('#audioLinkName').value = '';
    renderAudio(); toast('登録しました（保存を押すと確定します）');
  });

  /* ---------- Earth Studio 映像 ---------- */
  function renderVideos() {
    const list = state.current.data.videos || [];
    $('#videoList').innerHTML = list.map((v, i) => `
      <div class="video-card">
        ${mediaEmbed(v.url, 'video')}
        <div class="cap"><span>🌏 ${esc(v.title)}</span><button type="button" class="mini owner-only" data-del-video="${i}">✕</button></div>
      </div>`).join('') || '<p class="hint">まだ映像はありません</p>';
  }
  $('#videoList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del-video]'); if (!b) return;
    state.current.data.videos.splice(Number(b.dataset.delVideo), 1); renderVideos();
  });
  $('#addVideoBtn').addEventListener('click', () => {
    const url = $('#videoUrl').value.trim(); if (!url) return toast('映像のURLを入力してください', true);
    state.current.data.videos.push({ title: $('#videoTitle').value.trim() || 'Earth Studio映像', url, source: 'link' });
    $('#videoUrl').value = ''; $('#videoTitle').value = '';
    renderVideos(); toast('登録しました（保存を押すと確定します）');
  });

  /* ---------- Driveアップロード ---------- */
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(',')[1]);
      fr.onerror = reject;
      fr.readAsDataURL(file);
    });
  }
  $$('[data-upload]').forEach(input => input.addEventListener('change', async () => {
    const file = input.files[0]; input.value = '';
    if (!file) return;
    const max = CFG.MAX_UPLOAD_MB || 25;
    if (file.size > max * 1048576) return toast(`${max}MBを超えるファイルは、Driveに直接アップしてから共有リンクを登録してください`, true);
    if (!state.current.id) { if (!(await saveCurrent(true))) return; }
    loading(true, `アップロード中…（${(file.size / 1048576).toFixed(1)}MB）`);
    try {
      const base64 = await fileToBase64(file);
      const kind = input.dataset.upload;
      const r = await api('uploadFile', { projectId: state.current.id, kind, name: file.name, mimeType: file.type, base64 });
      const f = r.file;
      if (kind === 'jacket') { form.jacketUrl.value = f.url; renderJacket(); }
      if (kind === 'audio') { readTracks(); state.current.data.audioFiles.push({ name: f.name, url: f.url, fileId: f.fileId, source: 'upload' }); renderAudio(); }
      if (kind === 'video') { state.current.data.videos.push({ title: f.name.replace(/\.\w+$/, ''), url: f.url, fileId: f.fileId, source: 'upload' }); renderVideos(); }
      await saveCurrent(true);
      toast('アップロードして保存しました');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  }));

  /* ============================================================
   *  公開範囲・メンバー・LINE共有
   * ============================================================ */
  async function loadMembers() {
    if (!state.current?.id || !state.current.isOwner) return;
    try {
      const r = await api('listPermissions', { projectId: state.current.id });
      renderMembers(r.members);
    } catch (err) { toast(err.message, true); }
  }
  function renderMembers(members) {
    $('#memberBody').innerHTML = members.map(m => `
      <tr><td>👤 ${esc(m.name)}</td><td>${esc(m.emailMasked)}</td><td>${fmtDate(m.addedAt)}</td>
      <td><button type="button" class="btn btn-danger btn-sm" data-remove="${esc(m.userId)}">解除</button></td></tr>`).join('')
      || '<tr><td colspan="4" class="hint">まだ公開先メンバーはいません。上の検索から追加してください。</td></tr>';
  }
  $('#memberBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]'); if (!b) return;
    try {
      const r = await api('removeMember', { projectId: state.current.id, userId: b.dataset.remove });
      renderMembers(r.members); refreshProjects(); toast('公開先から外しました');
    } catch (err) { toast(err.message, true); }
  });

  async function setVisibility(id, visibility) {
    const r = await api('setVisibility', { id, visibility });
    if (state.current?.id === id) { state.current.visibility = r.visibility; renderVisibility(); }
    await refreshProjects();
    return r.visibility;
  }
  $('#visSwitch').addEventListener('click', async () => {
    if (!state.current?.id) { if (!(await saveCurrent(true))) return; }
    const next = state.current.visibility === 'shared' ? 'private' : 'shared';
    try {
      await setVisibility(state.current.id, next);
      toast(next === 'shared' ? '限定公開にしました。公開先メンバーを追加してください' : '非公開にしました');
    } catch (err) { toast(err.message, true); }
  });

  async function searchMembers() {
    const q = $('#memberQuery').value.trim();
    if (q.length < 2) return toast('2文字以上で検索してください', true);
    try {
      const r = await api('searchUsers', { q });
      $('#memberResults').innerHTML = r.users.map(u => `
        <li><span>👤 <b>${esc(u.name)}</b>　${esc(u.emailMasked)}　<small>${esc(u.id)}</small></span>
        <button type="button" class="btn btn-primary btn-sm" data-add="${esc(u.id)}">＋ 追加</button></li>`).join('')
        || '<li class="hint">該当する会員がいません（相手にも会員登録してもらってください）</li>';
    } catch (err) { toast(err.message, true); }
  }
  $('#memberSearchBtn').addEventListener('click', searchMembers);
  $('#memberQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchMembers(); } });
  $('#memberResults').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    if (!state.current?.id) { if (!(await saveCurrent(true))) return; }
    try {
      const r = await api('addMember', { projectId: state.current.id, userId: b.dataset.add });
      renderMembers(r.members);
      b.closest('li').remove();
      if (state.current.visibility !== 'shared' && confirm('メンバーを追加しました。このCDを「限定公開」に切り替えますか？')) {
        await setVisibility(state.current.id, 'shared');
      }
      refreshProjects();
      toast('公開先に追加しました');
    } catch (err) { toast(err.message, true); }
  });

  function shareUrl(id) { return `${location.origin}${location.pathname}?p=${encodeURIComponent(id)}`; }
  function shareMessage(p) {
    return `🎵「${p.title}」のCDを${state.user?.name || ''}が共有しました。\n` +
      `${(p.data?.tracks || []).length}曲入り${p.data?.notes ? '・メッセージ付き' : ''}です。\n` +
      `▼こちらから（${CFG.APP_NAME}にログインしてご覧ください）\n${shareUrl(p.id)}`;
  }
  async function ensureSharable() {
    if (!state.current?.id) { if (!(await saveCurrent(true))) return false; }
    if (state.current.visibility !== 'shared') {
      if (!confirm('このCDは「非公開」です。限定公開にして共有しますか？')) return false;
      await setVisibility(state.current.id, 'shared');
    }
    return true;
  }
  $('#lineShareBtn').addEventListener('click', async () => {
    if (!(await ensureSharable())) return;
    window.open('https://line.me/R/msg/text/?' + encodeURIComponent(shareMessage(state.current)), '_blank', 'noopener');
  });
  $('#copyLinkBtn').addEventListener('click', async () => {
    if (!(await ensureSharable())) return;
    copyText(shareMessage(state.current));
  });

  /* ---------- 公開管理一覧 ---------- */
  function renderSharingTable() {
    const rows = state.projects.mine;
    $('#sharingBody').innerHTML = rows.map(p => `
      <tr>
        <td><b>💿 ${esc(p.title)}</b></td>
        <td><button type="button" class="switch" role="switch" aria-checked="${p.visibility === 'shared'}" data-toggle="${esc(p.id)}"><span></span></button>
          <small>${p.visibility === 'shared' ? '限定公開' : '非公開'}</small></td>
        <td>${p.memberCount}人</td>
        <td>${fmtDate(p.updatedAt)}</td>
        <td class="btn-row" style="margin:0">
          <button type="button" class="btn btn-ghost btn-sm" data-manage="${esc(p.id)}">👪 メンバー管理</button>
          <button type="button" class="btn btn-line btn-sm" data-line="${esc(p.id)}">LINE</button>
        </td>
      </tr>`).join('') || '<tr><td colspan="5" class="hint">まだCDがありません</td></tr>';
  }
  $('#sharingBody').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-toggle]');
    const m = e.target.closest('[data-manage]');
    const l = e.target.closest('[data-line]');
    try {
      if (t) {
        const p = state.projects.mine.find(x => x.id === t.dataset.toggle);
        await setVisibility(p.id, p.visibility === 'shared' ? 'private' : 'shared');
        renderSharingTable(); toast('公開設定を切り替えました');
      }
      if (m) { await openProject(m.dataset.manage); $('.share-box').scrollIntoView({ behavior: 'smooth' }); }
      if (l) {
        const p = state.projects.mine.find(x => x.id === l.dataset.line);
        if (p.visibility !== 'shared') return toast('先に「限定公開」に切り替えてください', true);
        window.open('https://line.me/R/msg/text/?' + encodeURIComponent(shareMessage({ id: p.id, title: p.title, data: { tracks: new Array(p.trackCount) } })), '_blank', 'noopener');
      }
    } catch (err) { toast(err.message, true); }
  });

  /* ============================================================
   *  AIアシスト（ダビング構成・レーベル文・ナレーション）
   * ============================================================ */
  function projectSummaryText() {
    const p = collectForm(); const d = p.data;
    const tracks = d.tracks.filter(t => t.title).map((t, i) => `${i + 1}. ${t.title}${t.artist ? ' / ' + t.artist : ''}${t.time ? ' (' + t.time + ')' : ''}`).join('\n');
    return `CDタイトル: ${p.title}\nアーティスト/作成者: ${d.artist || '不明'}\n枚数: ${d.copies}\n曲目:\n${tracks || '(未入力)'}\nメモ: ${d.notes || 'なし'}`;
  }
  function showAiResult(html) { const b = $('#aiResult'); b.hidden = false; b.innerHTML = html; }

  $('#aiOrderBtn').addEventListener('click', async () => {
    const tracks = (collectForm().data.tracks || []).filter(t => t.title);
    if (tracks.length < 2) return toast('曲を2曲以上入力してください', true);
    loading(true, 'AIが曲順を考えています…');
    try {
      const text = await askGemini({
        task: 'analysis', json: true,
        system: '入力された曲目だけを使い、曲を追加・削除しないでください。出力はJSONのみ。',
        prompt: `次のCDの曲順と構成を提案してください。聴きやすさ（盛り上がり・落ち着き・締め）や思い出の流れを考慮します。\n` +
          `出力形式: {"order":[元の曲番号(1始まり)...], "concept":"構成の狙い(60字以内)", "points":["ポイント1","ポイント2","ポイント3"]}\n\n${projectSummaryText()}`
      });
      const j = JSON.parse(text.replace(/^```json|```$/g, '').trim());
      const order = (j.order || []).map(n => tracks[n - 1]).filter(Boolean);
      const valid = order.length === tracks.length;
      showAiResult(`<b>🎼 ${esc(j.concept || '構成案')}</b>\n${order.map((t, i) => `${i + 1}. ${esc(t.title)}`).join('\n')}\n\n` +
        (j.points || []).map(p => '・' + esc(p)).join('\n') +
        (valid ? `\n\n<button type="button" class="btn btn-primary btn-sm" id="applyOrderBtn">この曲順を反映する</button>` : '\n\n⚠️ 曲数が一致しないため自動反映できません'));
      if (valid) $('#applyOrderBtn').onclick = () => { state.current.data.tracks = order.concat(state.current.data.tracks.filter(t => !t.title)); renderTracks(); toast('反映しました（保存を押すと確定）'); };
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  $('#aiLabelBtn').addEventListener('click', async () => {
    loading(true, 'AIがレーベル文案を作っています…');
    try {
      const text = await askGemini({
        task: 'chat',
        prompt: `次のCDのレーベル面（盤面）とジャケットに載せる文案を3パターン作ってください。各パターンは「キャッチコピー(15字以内)」「サブタイトル(25字以内)」「デザインのヒント(1行)」で。\n\n${projectSummaryText()}\nレーベルメモ: ${form.labelMemo.value || 'なし'}`
      });
      showAiResult(esc(text) + `\n\n<button type="button" class="btn btn-ghost btn-sm" id="appendLabelBtn">レーベルメモに追記</button>`);
      $('#appendLabelBtn').onclick = () => { form.labelMemo.value = (form.labelMemo.value ? form.labelMemo.value + '\n\n' : '') + text; toast('追記しました'); };
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  const NARRATION_SYSTEM =
    'あなたはナレーション原稿の本文だけを出力する装置です。' +
    '出力はそのまま音声合成で読み上げられます。次のものは絶対に出力しないでください：' +
    '「はい」「承知しました」「かしこまりました」などの返事、「以下の文章を読み上げます」「〜で読み上げてください」などの前置き・説明・指示、' +
    '見出し、記号、箇条書き、括弧書きの演出指示（例：（明るく））、締めの問いかけ。' +
    '一文目からナレーション本文を始め、最後の一文で終えてください。';

  $('#aiNarrationBtn').addEventListener('click', async () => {
    loading(true, 'AIが紹介ナレーションを書いています…');
    try {
      const text = await askGemini({
        task: 'chat', system: NARRATION_SYSTEM,
        prompt: `次のCDを、贈る相手に向けてあたたかく紹介する200〜300字のナレーション本文。\n\n${projectSummaryText()}`
      });
      form.narration.value = cleanNarration(text);
      toast('ナレーション欄に入れました。▶で読み上げできます');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });

  $('#speakNarrationBtn').addEventListener('click', () => speak(form.narration.value));
  $('#stopSpeakBtn').addEventListener('click', stopSpeaking);

  /* ============================================================
   *  AIサポートチャット
   * ============================================================ */
  function renderChat() {
    const log = $('#chatLog');
    log.innerHTML = state.chat.map((m, i) => `
      <div class="msg ${m.role === 'user' ? 'user' : 'ai'}">${esc(m.text)}
      ${m.role === 'model' ? `<div class="speak"><button type="button" class="mini" data-speak="${i}">🔊 読み上げ</button></div>` : ''}</div>`).join('')
      || '<p class="hint">👋 こんにちは！CD作りのこと、なんでも聞いてください。</p>';
    log.scrollTop = log.scrollHeight;
  }
  $('#chatLog').addEventListener('click', (e) => {
    const b = e.target.closest('[data-speak]'); if (b) speak(state.chat[Number(b.dataset.speak)].text);
  });
  $('#chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (Voice.isActive()) Voice.stop();
    const input = $('#chatInput'); const q = input.value.trim(); if (!q) return;
    const history = state.chat.slice(-10);
    state.chat.push({ role: 'user', text: q }); input.value = ''; renderChat();
    const guideText = GUIDE.map((g, i) => `${i + 1}. ${g.title}: ${g.text}`).join('\n');
    try {
      const a = await askGemini({
        task: 'chat', history, prompt: q,
        system: '回答は読み上げにも使うため、記号や見出し記法（#,*）は使わず、普通の文章で答えてください。前置きの「はい、承知しました」は不要です。\n' +
          'アプリの使い方:\n' + guideText
      });
      const clean = a.replace(/\*\*|^#+\s/gm, '');
      state.chat.push({ role: 'model', text: clean }); renderChat();
      if ($('#chatAutoSpeak').checked) speak(clean);
    } catch (err) {
      state.chat.push({ role: 'model', text: '⚠️ ' + err.message }); renderChat();
    }
  });

  /* ============================================================
   *  使い方ガイド（図解風ステップ）
   * ============================================================ */
  const GUIDE = [
    { pic: '📝', title: '会員登録をする', flow: '新規会員登録 → 注意事項に✅ → 登録',
      text: 'はじめに「新規会員登録」でお名前とメールアドレスを入れます。注意事項を読んで、四つのチェックをすべて入れると登録ボタンが押せるようになります。' },
    { pic: '🔑', title: '仮パスワードでログイン', flow: '仮パスワード → ログイン → 新しいパスワード',
      text: '画面とメールに仮パスワードが届きます。それでログインすると、新しいパスワードを決める画面になります。英字と数字を混ぜて八文字以上にしてください。目のマークを押すと、入力した文字を確認できます。' },
    { pic: '💿', title: '新しいCDを作る', flow: '＋新しいCDを作る → タイトル → 曲目',
      text: '左の「新しいCDを作る」を押して、タイトルと曲目を入れます。曲の順番は三角のボタンで入れ替えられます。合計時間が八十分を超えると赤字でお知らせします。' },
    { pic: '🎤', title: '話して入力する', flow: '🎤を押す → ゆっくり話す → 停止',
      text: 'マイクのボタンを押すと、話した言葉が文字になります。考えながら話して少し間があいても大丈夫です。話し終わったら停止を押してください。しばらく黙っていると自動で区切ります。' },
    { pic: '📤', title: '音声・写真・映像を登録', flow: 'アップロード または Driveリンク',
      text: '音声ファイルやジャケット写真、グーグルアーススタジオで作った映像をアップロードできます。大きなファイルは、グーグルドライブに入れてから共有リンクを貼り付けてください。' },
    { pic: '📀', title: 'CDから取り込んでコピーを作る', flow: 'CD取り込み・コピー → フォルダを選ぶ → WAVを作る → 書き込みツール',
      text: '「CD取り込み・コピー」の画面で、CDの曲を読み込みます。マックはCDをそのまま選べます。ウィンドウズは、ウィンドウズメディアプレーヤーでWAV形式に取り込んでから、そのフォルダを選びます。書き込み用データを作ったら、書き込みツールを使って空のCDアールに書き込みます。' },
    { pic: '🏷️', title: 'CDのラベルを作る', flow: 'CDラベル → 文字・配色を選ぶ → 印刷',
      text: '「CDラベル」の画面で、CDの盤面、ジャケットの表、裏ジャケットの三つのラベルを作れます。タイトルや曲目は自動で入ります。配色の見本を押すだけで色が変わり、AIに文案と配色を提案してもらうこともできます。市販のラベル用紙に、実際の大きさで印刷できます。' },
    { pic: '✨', title: 'AIに手伝ってもらう', flow: '曲順提案 / レーベル文案 / ナレーション',
      text: 'AIアシストのボタンで、曲順の提案、レーベルの文案、紹介ナレーションを作れます。ナレーションは再生ボタンで読み上げできます。' },
    { pic: '👪', title: '家族・友人にだけ公開', flow: '検索 → 追加 → 限定公開にする',
      text: '作ったCDは最初は非公開です。公開範囲の欄で家族や友人を検索して追加し、スイッチを限定公開にすると、その人たちだけが見られます。' },
    { pic: '💬', title: 'LINEで知らせる', flow: 'LINEで送る → 相手を選んで送信',
      text: '「LINEで送る」を押すと、案内文とリンクが入った状態でLINEが開きます。相手を選んで送るだけです。リンクをコピーして、メールで送ることもできます。' },
    { pic: '⚖️', title: '大切なお約束', flow: '私的利用の範囲で',
      text: 'ダビングは家族や自分で楽しむ範囲にとどめ、販売やインターネットへの公開はしないでください。トラブルは当事者どうしで解決していただき、利用は自己責任でお願いします。' }
  ];

  function renderGuides() {
    $$('.guide-host').forEach(host => {
      const node = $('#guideTemplate').content.cloneNode(true);
      $('.steps', node).innerHTML = GUIDE.map((g, i) => `
        <li>
          <div class="pic" aria-hidden="true">${g.pic}</div>
          <div>
            <h4>${esc(g.title)}</h4>
            <p>${esc(g.text)}</p>
            <div class="flow">➡ ${esc(g.flow)}</div>
            <button type="button" class="mini" data-guide-speak="${i}">🔊 この説明を聞く</button>
          </div>
        </li>`).join('');
      host.innerHTML = ''; host.appendChild(node);
    });
  }
  document.addEventListener('click', (e) => {
    const one = e.target.closest('[data-guide-speak]');
    if (one) { const g = GUIDE[Number(one.dataset.guideSpeak)]; speak(`${g.title}。${g.text}`); }
    if (e.target.closest('.guide-speak-all')) speak(GUIDE.map((g, i) => `ステップ${i + 1}、${g.title}。${g.text}`).join('\n'));
    if (e.target.closest('.guide-stop')) stopSpeaking();
  });

  /* ============================================================
   *  モーダル（ガイド・設定）
   * ============================================================ */
  $$('dialog [data-close]').forEach(b => b.addEventListener('click', () => { b.closest('dialog').close(); }));
  $('#helpBtn').addEventListener('click', () => $('#helpDialog').showModal());
  $('#helpDialog').addEventListener('close', stopSpeaking);

  const sForm = $('#settingsForm');
  $('#settingsBtn').addEventListener('click', () => {
    const s = settings();
    sForm.key1.value = s.key1 || ''; sForm.key2.value = s.key2 || ''; sForm.key3.value = s.key3 || '';
    sForm.route.value = s.route || '';
    sForm.voice.value = s.voice || CFG.TTS_DEFAULT_VOICE;
    sForm.ttsEngine.value = s.ttsEngine || 'gemini';
    $('#settingsConn').innerHTML = isMock()
      ? '🧪 <b>モック動作モード</b>（config.js の GAS_WEB_APP_URL が未設定）。データはこのブラウザ内だけに保存されます。'
      : `🌐 本番接続：<code>${esc(CFG.GAS_WEB_APP_URL)}</code><br>現在のAI経路：${getRoute() === 'gas' ? 'GAS経由' : 'ブラウザ直接'}`;
    $('#clearMockBtn').hidden = !isMock();
    $('#settingsDialog').showModal();
  });
  $('#saveSettingsBtn').addEventListener('click', () => {
    saveSettings({
      key1: sForm.key1.value.trim(), key2: sForm.key2.value.trim(), key3: sForm.key3.value.trim(),
      route: sForm.route.value, voice: sForm.voice.value, ttsEngine: sForm.ttsEngine.value
    });
    toast('設定を保存しました');
  });
  $('#testAiBtn').addEventListener('click', async () => {
    saveSettings({ key1: sForm.key1.value.trim(), key2: sForm.key2.value.trim(), key3: sForm.key3.value.trim(), route: sForm.route.value });
    loading(true, 'AIに接続しています…');
    try {
      const a = await askGemini({ prompt: '接続テストです。「接続OK」と一言だけ返してください。', task: 'chat' });
      toast('✅ ' + a.slice(0, 40));
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });
  $('#clearMockBtn').addEventListener('click', () => {
    if (!confirm('モックの会員・CDデータをすべて消去します。よろしいですか？')) return;
    Mock.clear(); $('#settingsDialog').close(); forceLogout('モックデータを消去しました');
  });

  /* ============================================================
   *  CD取り込み・コピー
   *   ・Mac: CD内のAIFFを直接読み込み / Windows: WMPで取り込んだWAV等を読み込み
   *   ・曲目反映 / MP3化してDrive保存 / CD規格WAV(44.1kHz/16bit/2ch)書き出し
   *   ・実際の書き込みは tools/ のヘルパー（Windows: IMAPI2, Mac: drutil）
   * ============================================================ */
  const CD = (() => {
    const AUDIO_EXT = /\.(wav|wave|aif|aiff|aifc|flac|mp3|m4a|aac|ogg|oga|opus|webm)$/i;
    const CD_MAX_SEC = 80 * 60;
    let items = [];   // {id, name, title, include, duration, status, file?, buffer?(ArrayBuffer), fileId?, url?}
    let folderName = '';
    let busy = false;

    const fmtSec = (s) => { s = Math.round(s || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
    const natural = (a, b) => a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' });

    function guessTitle(fileName) {
      let t = fileName.replace(/\.[^.]+$/, '').replace(/\u3000/g, ' ').trim();
      if (/^\d+\s*audio\s*track$/i.test(t)) return '';                       // Mac: "1 Audio Track"
      t = t.replace(/^\s*(disc\s*\d+[-_ ]*)?\d{1,3}\s*[-_.)\]]?\s*/i, '');  // 先頭の曲番号を除去
      if (/^(audio\s*)?track\s*\d*$/i.test(t) || /^トラック\s*\d*$/.test(t)) return ''; // WMP: "トラック 1"
      return t.trim();
    }

    function progress(on, pct = 0, text = '') {
      $('#cdProgressBox').hidden = !on;
      $('#cdProgress').value = pct;
      $('#cdProgressText').textContent = text;
    }
    const tick = () => new Promise(r => setTimeout(r, 0));

    function needAgree() {
      if (!$('#cdAgree').checked) { toast('先に「私的利用の範囲で複製します」にチェックしてください', true); return false; }
      return true;
    }

    function refreshTarget() {
      const p = state.current;
      $('#cdTargetName').textContent = p
        ? `💿 ${p.title || '（無題・未保存）'}${p.isOwner ? '' : `（${p.ownerName}さんから共有）`}`
        : '（未選択）— 「ダビング依頼」タブでCDを開くか、取り込み後に自動で新規作成されます';
    }

    /* ---------- ヘッダーから長さを取得（全体を読み込まない） ---------- */
    async function headerDuration(file) {
      const head = await file.slice(0, 131072).arrayBuffer();
      const v = new DataView(head);
      const id = (o) => o + 4 <= v.byteLength ? String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)) : '';
      try {
        if (id(0) === 'RIFF' && id(8) === 'WAVE') {
          let p = 12, byteRate = 0;
          while (p + 8 <= v.byteLength) {
            const cid = id(p); const len = v.getUint32(p + 4, true);
            if (cid === 'fmt ') byteRate = v.getUint32(p + 16, true);
            if (cid === 'data') return byteRate ? Math.min(len, file.size - p - 8) / byteRate : 0;
            p += 8 + len + (len % 2);
          }
        }
        if (id(0) === 'FORM' && (id(8) === 'AIFF' || id(8) === 'AIFC')) {
          let p = 12;
          while (p + 8 <= v.byteLength) {
            const cid = id(p); const len = v.getUint32(p + 4);
            if (cid === 'COMM') return v.getUint32(p + 10) / ext80(v, p + 16);
            p += 8 + len + (len % 2);
          }
        }
      } catch {}
      return null;
    }
    function mediaDuration(blob) {
      return new Promise((resolve) => {
        const a = new Audio(); const u = URL.createObjectURL(blob);
        const done = (d) => { URL.revokeObjectURL(u); resolve(isFinite(d) ? d : 0); };
        a.preload = 'metadata';
        a.onloadedmetadata = () => done(a.duration);
        a.onerror = () => done(0);
        setTimeout(() => done(0), 15000);
        a.src = u;
      });
    }

    /* ---------- AIFF（Mac の音楽CD）パーサ ---------- */
    function ext80(v, o) {
      const exp = v.getUint16(o) & 0x7fff;
      const hi = v.getUint32(o + 2), lo = v.getUint32(o + 6);
      if (exp === 0 && hi === 0 && lo === 0) return 0;
      return (hi * 4294967296 + lo) * Math.pow(2, exp - 16383 - 63);
    }
    function parseAIFF(buf) {
      const v = new DataView(buf);
      const id = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
      if (id(0) !== 'FORM') return null;
      const form = id(8);
      if (form !== 'AIFF' && form !== 'AIFC') return null;
      let p = 12, ch = 0, frames = 0, bits = 16, rate = 44100, dataOff = -1, little = false;
      while (p + 8 <= v.byteLength) {
        const cid = id(p); const len = v.getUint32(p + 4); const b = p + 8;
        if (cid === 'COMM') {
          ch = v.getUint16(b); frames = v.getUint32(b + 2); bits = v.getUint16(b + 6); rate = ext80(v, b + 8);
          if (form === 'AIFC') {
            const comp = id(b + 18);
            if (comp === 'sowt') little = true;
            else if (comp !== 'NONE') throw new Error('圧縮形式のAIFFは読み込めません');
          }
        } else if (cid === 'SSND') {
          dataOff = b + 8 + v.getUint32(b);
        }
        p = b + len + (len % 2);
      }
      if (!ch || dataOff < 0) throw new Error('AIFFの形式を読み取れませんでした');
      const bps = bits / 8;
      frames = Math.min(frames, Math.floor((v.byteLength - dataOff) / (bps * ch)));
      const chans = Array.from({ length: ch }, () => new Float32Array(frames));
      let o = dataOff;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < ch; c++) {
          let s;
          if (bits === 16) s = v.getInt16(o, little) / 32768;
          else if (bits === 24) {
            const b0 = v.getUint8(o), b1 = v.getUint8(o + 1), b2 = v.getUint8(o + 2);
            let x = little ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
            if (x & 0x800000) x -= 0x1000000;
            s = x / 8388608;
          } else if (bits === 8) s = v.getInt8(o) / 128;
          else if (bits === 32) s = v.getInt32(o, little) / 2147483648;
          else throw new Error(bits + 'bitのAIFFは未対応です');
          chans[c][i] = s; o += bps;
        }
      }
      return { sampleRate: rate, channels: chans, length: frames };
    }

    /* ---------- デコード → CD規格（44.1kHz / ステレオ） ---------- */
    async function getArrayBuffer(item) {
      if (item.buffer) return item.buffer;
      if (item.file) return item.file.arrayBuffer();
      throw new Error('音声データがありません');
    }
    async function toCdPcm(item) {
      const ab = await getArrayBuffer(item);
      const aiff = parseAIFF(ab);
      let buffer;
      if (aiff) {
        if (Math.round(aiff.sampleRate) === 44100 && aiff.channels.length === 2) return [aiff.channels[0], aiff.channels[1]];
        if (aiff.channels.length === 1 && Math.round(aiff.sampleRate) === 44100) return [aiff.channels[0], aiff.channels[0]];
        buffer = new AudioBuffer({ length: aiff.length, numberOfChannels: aiff.channels.length, sampleRate: aiff.sampleRate });
        aiff.channels.forEach((d, i) => buffer.copyToChannel(d, i));
      } else {
        const dec = new OfflineAudioContext(2, 1, 44100); // 44.1kHzでデコード（自動リサンプリング）
        buffer = await dec.decodeAudioData(ab.slice(0));
        if (buffer.sampleRate === 44100) {
          if (buffer.numberOfChannels === 1) { const d = buffer.getChannelData(0); return [d, d]; }
          if (buffer.numberOfChannels === 2) return [buffer.getChannelData(0), buffer.getChannelData(1)];
        }
      }
      const len = Math.ceil(buffer.duration * 44100);
      const off = new OfflineAudioContext(2, len, 44100);
      const src = off.createBufferSource(); src.buffer = buffer; src.connect(off.destination); src.start();
      const r = await off.startRendering();
      return [r.getChannelData(0), r.getChannelData(1)];
    }

    function toInt16(f32) {
      const out = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) {
        const s = f32[i] < -1 ? -1 : f32[i] > 1 ? 1 : f32[i];
        out[i] = s < 0 ? s * 32768 : s * 32767;
      }
      return out;
    }

    function encodeWav(L, R) {
      const n = L.length;
      const buf = new ArrayBuffer(44 + n * 4);
      const v = new DataView(buf);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
      v.setUint32(24, 44100, true); v.setUint32(28, 44100 * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
      w(36, 'data'); v.setUint32(40, n * 4, true);
      const pcm = new Int16Array(buf, 44, n * 2);
      for (let i = 0, j = 0; i < n; i++, j += 2) {
        const l = L[i] < -1 ? -1 : L[i] > 1 ? 1 : L[i];
        const r = R[i] < -1 ? -1 : R[i] > 1 ? 1 : R[i];
        pcm[j] = l < 0 ? l * 32768 : l * 32767;
        pcm[j + 1] = r < 0 ? r * 32768 : r * 32767;
      }
      return new Blob([buf], { type: 'audio/wav' });
    }

    let lamePromise = null;
    function loadLame() {
      if (window.lamejs) return Promise.resolve();
      if (!lamePromise) {
        lamePromise = new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
          s.onload = () => resolve(); s.onerror = () => { lamePromise = null; reject(new Error('MP3変換ライブラリを読み込めませんでした')); };
          document.head.appendChild(s);
        });
      }
      return lamePromise;
    }
    async function encodeMp3(L, R, kbps, onPct) {
      await loadLame();
      const enc = new lamejs.Mp3Encoder(2, 44100, kbps);
      const l16 = toInt16(L), r16 = toInt16(R);
      const chunks = []; const step = 1152;
      for (let i = 0; i < l16.length; i += step) {
        const mp3 = enc.encodeBuffer(l16.subarray(i, i + step), r16.subarray(i, i + step));
        if (mp3.length) chunks.push(new Uint8Array(mp3));
        if ((i / step) % 400 === 0) { onPct && onPct(i / l16.length); await tick(); }
      }
      const end = enc.flush(); if (end.length) chunks.push(new Uint8Array(end));
      return new Blob(chunks, { type: 'audio/mpeg' });
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result).split(',')[1]);
        fr.onerror = reject; fr.readAsDataURL(blob);
      });
    }
    function base64ToBuffer(b64) {
      const bin = atob(b64); const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8.buffer;
    }

    /* ---------- 一覧表示 ---------- */
    function render() {
      const body = $('#cdTrackBody');
      let no = 0;
      body.innerHTML = items.map((it, i) => {
        if (it.include) no++;
        return `<tr class="${it.include ? '' : 'off'}">
          <td><input type="checkbox" data-cd-inc="${i}" ${it.include ? 'checked' : ''}></td>
          <td><b>${it.include ? no : '-'}</b></td>
          <td><input type="text" data-cd-title="${i}" value="${esc(it.title)}" placeholder="トラック${i + 1}"></td>
          <td class="fname" title="${esc(it.name)}">${esc(it.name)}</td>
          <td>${it.duration == null ? '…' : fmtSec(it.duration)}</td>
          <td class="${it.statusCls || ''}" title="${esc(it.statusTitle || '')}">${esc(it.status || '')}${it.statusTitle ? ' ⓘ' : ''}</td>
          <td style="white-space:nowrap">
            <button type="button" class="mini" data-cd-act="up" data-i="${i}">▲</button>
            <button type="button" class="mini" data-cd-act="down" data-i="${i}">▼</button>
            <button type="button" class="mini" data-cd-act="del" data-i="${i}">✕</button>
          </td></tr>`;
      }).join('') || '<tr><td colspan="7" class="hint">まだ曲がありません。上のボタンからCD（またはフォルダ）を選んでください。</td></tr>';
      const total = items.filter(x => x.include).reduce((a, x) => a + (x.duration || 0), 0);
      const pct = Math.min(100, total / CD_MAX_SEC * 100);
      const bar = $('#cdMeterBar');
      bar.style.width = pct + '%';
      bar.classList.toggle('over', total > CD_MAX_SEC);
      $('#cdTotal').textContent = `合計 ${fmtSec(total)} / 80:00（${items.filter(x => x.include).length}曲）` +
        (total > CD_MAX_SEC ? '　⚠️ 1枚のCD-Rに入りません。「使う」のチェックを外して調整してください' : '');
    }

    $('#cdTrackBody').addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.cdTitle != null) items[Number(t.dataset.cdTitle)].title = t.value;
    });
    $('#cdTrackBody').addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.cdInc != null) { items[Number(t.dataset.cdInc)].include = t.checked; render(); }
    });
    $('#cdTrackBody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cd-act]'); if (!b || busy) return;
      const i = Number(b.dataset.i);
      if (b.dataset.cdAct === 'up' && i > 0) [items[i - 1], items[i]] = [items[i], items[i - 1]];
      if (b.dataset.cdAct === 'down' && i < items.length - 1) [items[i + 1], items[i]] = [items[i], items[i + 1]];
      if (b.dataset.cdAct === 'del') items.splice(i, 1);
      render();
    });

    /* ---------- 読み込み ---------- */
    async function addFiles(fileList, fromFolder) {
      const all = Array.from(fileList || []);
      if (all.some(f => /\.cda$/i.test(f.name)) && !all.some(f => AUDIO_EXT.test(f.name))) {
        alert('Windowsの音楽CD（Track01.cda など）は、ブラウザから直接は読めません。\n\nWindows Media Player の「CDの取り込み」（形式：WAV）で取り込んでから、取り込まれたフォルダを選んでください。\n（「📀 CD取り込み・コピー」画面の「🪟 Windowsの場合」に手順があります）');
        return;
      }
      const files = all.filter(f => AUDIO_EXT.test(f.name)).sort((a, b) => natural(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
      if (!files.length) return toast('音声ファイルが見つかりませんでした', true);
      if (fromFolder && files[0].webkitRelativePath) folderName = files[0].webkitRelativePath.split('/')[0];
      const start = items.length;
      files.forEach((f, k) => items.push({
        id: Date.now() + '_' + k, name: f.name, title: guessTitle(f.name), include: true, duration: null, status: '読込済', file: f
      }));
      render();
      for (let i = start; i < items.length; i++) {
        const it = items[i];
        it.duration = (await headerDuration(it.file)) ?? (await mediaDuration(it.file));
        render();
      }
      toast(`${files.length}曲を読み込みました`);
    }
    $('#cdFolderInput').addEventListener('change', (e) => { addFiles(e.target.files, true); e.target.value = ''; });
    $('#cdFileInput').addEventListener('change', (e) => { addFiles(e.target.files, false); e.target.value = ''; });
    $('#cdClearBtn').addEventListener('click', () => { if (!busy) { items = []; folderName = ''; render(); } });

    $('#cdFromDriveBtn').addEventListener('click', async () => {
      const p = state.current;
      if (!p?.id) return toast('「ダビング依頼」タブで、音源が登録されたCDを開いてください', true);
      const list = (p.data.audioFiles || []);
      if (!list.length) return toast('このCDにはDrive音源が登録されていません', true);
      if (busy) return; busy = true;
      try {
        for (let k = 0; k < list.length; k++) {
          const a = list[k];
          progress(true, (k / list.length) * 100, `Driveから読み込み中… ${k + 1}/${list.length}「${a.name}」`);
          let ab;
          try {
            if (/^(data:|blob:)/.test(a.url)) ab = await (await fetch(a.url)).arrayBuffer();
            else {
              const fid = a.fileId || driveId(a.url);
              if (!fid) throw new Error('DriveのファイルIDが分かりません');
              const r = await api('getFileData', { projectId: p.id, fileId: fid });
              ab = base64ToBuffer(r.base64);
            }
          } catch (err) {
            items.push({ id: 'd' + k, name: a.name, title: guessTitle(a.name), include: false, duration: 0, status: '読込失敗', statusCls: 'st-err' });
            toast(`「${a.name}」：${err.message}`, true);
            continue;
          }
          const blob = new Blob([ab]);
          items.push({ id: 'd' + k + Date.now(), name: a.name, title: guessTitle(a.name), include: true, duration: await mediaDuration(blob), status: 'Drive', buffer: ab });
          render();
        }
        // 曲目リストのタイトルがあれば順番に当てはめる
        const tracks = (p.data.tracks || []).filter(t => t.title);
        if (tracks.length === items.length) items.forEach((it, i) => { if (!it.title) it.title = tracks[i].title; });
        render();
        toast('Driveの音源を読み込みました');
      } finally { busy = false; progress(false); }
    });

    const selected = () => items.filter(x => x.include && (x.file || x.buffer));

    /* ---------- ② 曲目に反映 ---------- */
    $('#cdApplyTracksBtn').addEventListener('click', () => {
      const sel = items.filter(x => x.include);
      if (!sel.length) return toast('曲がありません', true);
      if (!state.current || !state.current.isOwner) {
        state.current = { id: null, title: folderName || 'CDから取り込み', isOwner: true, visibility: 'private', ownerName: state.user?.name, data: emptyData() };
      }
      const artist = state.current.data.artist || '';
      state.current.data.tracks = sel.map((x, i) => ({ title: x.title || `トラック${i + 1}`, artist, time: fmtSec(x.duration) }));
      setMainTab('projects');
      renderEditor();
      toast('曲目リストに反映しました。「💾 保存する」で確定してください');
    });

    /* ---------- ② MP3にしてDriveへ ---------- */
    $('#cdUploadBtn').addEventListener('click', async () => {
      if (!needAgree() || busy) return;
      const sel = selected();
      if (!sel.length) return toast('アップロードする曲がありません', true);
      if (!state.current || !state.current.isOwner) {
        state.current = { id: null, title: folderName || 'CDから取り込み', isOwner: true, visibility: 'private', ownerName: state.user?.name, data: emptyData() };
        renderEditor();
      }
      if (!state.current.id && !(await saveCurrent(true))) return;
      const kbps = Number($('#cdMp3Rate').value) || 192;
      busy = true;
      let ok = 0;
      try {
        for (let k = 0; k < sel.length; k++) {
          const it = sel[k]; const no = String(k + 1).padStart(2, '0');
          const base = (k / sel.length) * 100;
          try {
            progress(true, base, `${no}「${it.title || it.name}」を変換中…`);
            const [L, R] = await toCdPcm(it);
            const mp3 = await encodeMp3(L, R, kbps, (r) => progress(true, base + r * 70 / sel.length, `${no}「${it.title || it.name}」をMP3に変換中… ${Math.round(r * 100)}%`));
            if (mp3.size > (CFG.MAX_UPLOAD_MB || 25) * 1048576) throw new Error('ファイルが大きすぎます。音質を下げてください');
            progress(true, base + 75 / sel.length, `${no}「${it.title || it.name}」をDriveへ保存中…（${(mp3.size / 1048576).toFixed(1)}MB）`);
            const r = await api('uploadFile', {
              projectId: state.current.id, kind: 'audio',
              name: `${no} ${safeName(it.title || it.name.replace(/\.[^.]+$/, ''))}.mp3`,
              mimeType: 'audio/mpeg', base64: await blobToBase64(mp3)
            });
            state.current.data.audioFiles.push({ name: r.file.name, url: r.file.url, fileId: r.file.fileId, source: 'cd' });
            it.status = '保存済'; it.statusCls = 'st-ok'; ok++;
          } catch (err) {
            it.status = 'エラー'; it.statusCls = 'st-err'; it.statusTitle = err.message;
            toast(`「${it.title || it.name}」：${err.message}`, true);
          }
          render();
        }
        if (!state.current.data.tracks.some(t => t.title)) {
          state.current.data.tracks = sel.map((x, i) => ({ title: x.title || `トラック${i + 1}`, artist: state.current.data.artist || '', time: fmtSec(x.duration) }));
        }
        renderEditor();
        await saveCurrent(true);
        toast(`${ok}曲をDriveへ保存しました`);
      } finally { busy = false; progress(false); }
    });

    /* ---------- ③ 書き込み用WAV ---------- */
    const README_TXT = (n, title) =>
      `【${title}】書き込み用データ（${n}曲・CD規格WAV 44.1kHz/16bit/ステレオ）\r\n\r\n` +
      `■ Windows\r\n  cd-burn.bat と cd-burn.ps1 を同じ場所に置き、cd-burn.bat をダブルクリック。\r\n  このフォルダと枚数を選ぶと、空のCD-Rに音楽CDとして書き込みます。\r\n\r\n` +
      `■ Mac\r\n  ターミナルで bash cd-burn.command を実行し「2」を選んで、このフォルダを指定します。\r\n\r\n` +
      `※ 曲順はファイル名の番号順です。私的利用の範囲でご利用ください。\r\n`;

    $('#cdMakeWavBtn').addEventListener('click', async () => {
      if (!needAgree() || busy) return;
      const sel = selected();
      if (!sel.length) return toast('書き込む曲がありません', true);
      if (sel.length > 99) return toast('音楽CDは99曲までです', true);
      const total = sel.reduce((a, x) => a + (x.duration || 0), 0);
      if (total > CD_MAX_SEC && !confirm('合計が80分を超えています。1枚のCD-Rに入りきらない可能性があります。続けますか？')) return;

      let dir = null;
      if (window.showDirectoryPicker) {
        try {
          toast('保存先のフォルダを選んでください（新しい空のフォルダがおすすめ）');
          dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'cd-burn', startIn: 'music' });
        } catch (err) { if (err.name === 'AbortError') return; dir = null; }
        if (dir) {
          // 書き込み許可と、実際に書けるか（CDドライブ等でないか）を先に確認
          let perm = 'denied';
          try { perm = await dir.requestPermission({ mode: 'readwrite' }); } catch {}
          if (perm !== 'granted') {
            alert('保存先フォルダへの書き込みが許可されませんでした。\n\nもう一度「書き込み用データ（WAV）を作る」を押し、「ミュージック」などに新しいフォルダを作って選び、確認画面で「許可する」を押してください。');
            return;
          }
          try {
            const th = await dir.getFileHandle('.cdd_write_test', { create: true });
            const tw = await th.createWritable(); await tw.write('ok'); await tw.close();
            await dir.removeEntry('.cdd_write_test');
          } catch (err) {
            alert('このフォルダには保存できません（CDドライブや読み取り専用の場所の可能性があります）。\n\n「ミュージック」などに新しいフォルダを作って選び直してください。\n\n詳細：' + err.message);
            return;
          }
        }
        items.forEach(x => { if (x.include) { x.status = ''; x.statusCls = ''; x.statusTitle = ''; } });
        render();
      } else if (!confirm(`このブラウザではフォルダにまとめて保存できないため、${sel.length}個のファイルを順番にダウンロードします。よろしいですか？\n（Chrome / Edge ならフォルダに保存できます）`)) return;

      busy = true;
      const title = state.current?.title || folderName || 'CD';
      try {
        for (let k = 0; k < sel.length; k++) {
          const it = sel[k]; const no = String(k + 1).padStart(2, '0');
          const fname = `${no} ${safeName(it.title || 'トラック' + (k + 1))}.wav`;
          progress(true, (k / sel.length) * 100, `${no}「${it.title || it.name}」をCD規格に変換中…`);
          try {
            const [L, R] = await toCdPcm(it);
            await tick();
            const wav = encodeWav(L, R);
            if (dir) {
              const fh = await dir.getFileHandle(fname, { create: true });
              const ws = await fh.createWritable(); await ws.write(wav); await ws.close();
            } else {
              const a = document.createElement('a'); a.href = URL.createObjectURL(wav); a.download = fname;
              document.body.appendChild(a); a.click(); a.remove();
              setTimeout(() => URL.revokeObjectURL(a.href), 60000);
              await new Promise(r => setTimeout(r, 800));
            }
            it.status = 'WAV作成'; it.statusCls = 'st-ok';
          } catch (err) {
            it.status = 'エラー'; it.statusCls = 'st-err'; it.statusTitle = err.message;
            toast(`「${it.title || it.name}」：${err.message}`, true);
            render();
            if (/NotAllowed|NoModificationAllowed|Security|InvalidState/.test(err.name || '')) {
              alert('保存先への書き込みができなくなったため中止しました。\n保存先を選び直してください。\n\n詳細：' + err.message);
              break;
            }
          }
          render();
        }
        if (dir) {
          const fh = await dir.getFileHandle('はじめにお読みください.txt', { create: true });
          const ws = await fh.createWritable(); await ws.write(new Blob(['﻿' + README_TXT(sel.length, title)], { type: 'text/plain' })); await ws.close();
        }
        progress(true, 100, '完了しました');
        alert(`書き込み用データ（${sel.length}曲）を作成しました。\n\n次は「③」の書き込みツールで、空のCD-Rに書き込んでください。\n${dir ? '保存先：選んだフォルダ' : '保存先：ダウンロードフォルダ（新しいフォルダにまとめて移すと便利です）'}`);
      } finally { busy = false; setTimeout(() => progress(false), 1500); }
    });

    render();
    return { refreshTarget };
  })();

  /* ============================================================
   *  CDラベル作成（盤面・ジャケット表・裏ジャケット）
   *   ・Canvasに300dpiで描画 → プレビュー / PNG / Drive / A4実寸印刷
   * ============================================================ */
  const Label = (() => {
    const S = 300 / 25.4;                 // 1mm あたりのピクセル（300dpi）
    const mm = (v) => v * S;
    const FONTS = {
      maru:   { fam: 'Zen Maru Gothic', bold: 900, mid: 700 },
      mincho: { fam: 'Shippori Mincho', bold: 800, mid: 600 },
      gothic: { fam: 'Noto Sans JP',    bold: 800, mid: 500 }
    };
    const PALETTES = [
      { name: '夜空',       c1: '#1d2b53', c2: '#7e57c2', text: '#ffffff' },
      { name: 'クリスマス', c1: '#0f5132', c2: '#b02a37', text: '#fff8e7' },
      { name: '桜',         c1: '#fde2e4', c2: '#f4978e', text: '#5a2a27' },
      { name: '青空',       c1: '#cfe8ff', c2: '#3a86ff', text: '#0b2545' },
      { name: 'セピア',     c1: '#f4e9d8', c2: '#b08968', text: '#3e2c1c' },
      { name: '夕焼け',     c1: '#ffb703', c2: '#e85d04', text: '#ffffff' },
      { name: '森',         c1: '#e9edc9', c2: '#6a994e', text: '#1b3a1f' },
      { name: 'モノクロ',   c1: '#ffffff', c2: '#cfcfcf', text: '#111111' }
    ];
    const F = (id) => $('#lb' + id);
    let fileImageUrl = '';                // 取り込んだ元写真（dataURL・未保存）
    let origDiscUrl = '';                 // 切り抜いた元のCDラベル（dataURL・未保存）
    let origDiscRaw = '';                 // 元のCDラベル写真（切り抜き前）
    const imgCache = {};
    let renderTimer = null;
    let lastCanvas = {};

    /* ---------- フォーム ⇔ 設定 ---------- */
    function readForm() {
      return {
        title: F('Title').value.trim(), sub: F('Sub').value.trim(),
        catch: F('Catch').value.trim(), footer: F('Footer').value.trim(),
        template: F('Template').value, font: F('Font').value,
        c1: F('C1').value, c2: F('C2').value, text: F('Text').value,
        bg: F('Bg').value, dim: Number(F('Dim').value) / 100,
        tracksOnDisc: F('Tracks').checked,
        discBg: F('DiscBg').value, discNoText: F('DiscNoText').checked,
        origDiscDrive: state.current?.data?.label?.origDiscDrive || '',
        origPhotoDrive: state.current?.data?.label?.origPhotoDrive || '',
        outer: Number(F('Outer').value), hole: Number(F('Hole').value),
        faces: Number(F('Faces').value),
        offX: Number(F('OffX').value) || 0, offY: Number(F('OffY').value) || 0, gap: Number(F('Gap').value) || 137
      };
    }
    function writeForm(o) {
      const set = (id, v) => { if (v !== undefined && v !== null) F(id).value = v; };
      set('Title', o.title); set('Sub', o.sub); set('Catch', o.catch); set('Footer', o.footer);
      set('Template', o.template); set('Font', o.font); set('C1', o.c1); set('C2', o.c2); set('Text', o.text);
      set('Bg', o.bg); if (o.dim !== undefined) F('Dim').value = Math.round(o.dim * 100);
      if (o.tracksOnDisc !== undefined) F('Tracks').checked = !!o.tracksOnDisc;
      set('DiscBg', o.discBg); if (o.discNoText !== undefined) F('DiscNoText').checked = !!o.discNoText;
      set('Outer', o.outer); set('Hole', o.hole); set('Faces', o.faces); set('OffX', o.offX); set('OffY', o.offY); set('Gap', o.gap);
    }
    function today() { const d = new Date(); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; }
    function defaultsFromProject() {
      const p = state.current; const d = p?.data || {};
      const pal = PALETTES[0];
      return {
        title: p?.title || '', sub: d.artist || '', catch: '', footer: today(),
        template: 'simple', font: 'maru', c1: pal.c1, c2: pal.c2, text: pal.text,
        bg: d.jacketUrl ? 'jacket' : 'gradient', dim: 0.25, tracksOnDisc: true,
        outer: 116, hole: 41, faces: 2, offX: 0, offY: 0, gap: 137
      };
    }
    function tracks() {
      return ((state.current?.data?.tracks) || []).filter(t => t.title || t.time)
        .map((t, i) => ({ no: i + 1, title: t.title || `トラック${i + 1}`, time: t.time || '' }));
    }
    function totalTime(list) {
      const sec = list.reduce((a, t) => { const m = String(t.time).match(/^(\d+):(\d{1,2})$/); return a + (m ? +m[1] * 60 + +m[2] : 0); }, 0);
      return sec ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : '';
    }

    let openedId = null;
    function open() {
      const p = state.current;
      const pid = p ? (p.id || 'new') : null;
      if (pid !== openedId) {           // 別のCDに切り替えたら、取り込み中の写真はリセット
        openedId = pid; fileImageUrl = ''; origDiscUrl = ''; origDiscRaw = ''; crop.img = null;
        F('CropBox').hidden = true; F('ReadBox').hidden = true;
      }
      F('Target').textContent = p ? `💿 ${p.title || '（無題）'}${p.isOwner ? '' : `（${p.ownerName}さんから共有）`}` : '（未選択）— 「ダビング依頼」タブでCDを開いてください';
      const saved = p?.data?.label;
      writeForm(Object.assign(defaultsFromProject(), saved || {}));
      if (saved && !saved.title) F('Title').value = p.title || '';
      $('#lbDriveBtn').disabled = !p?.isOwner;
      $('#lbAiBtn').disabled = !p;
      allLoaded = false;
      if (scope === 'all') loadAllLabels(); else renderSaved();
      renderThumbs();
      schedule(0);
    }

    /* ---------- 画像の読み込み（Canvasを汚さないよう dataURL 化） ---------- */
    function loadImage(src) {
      return new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('画像を読み込めませんでした'));
        im.src = src;
      });
    }
    // data:/blob: はそのまま、Driveのリンクは GAS 経由で読み出して dataURL にする
    async function loadByUrl(url, projectId) {
      if (!url) return null;
      if (imgCache[url]) return imgCache[url];
      let src = url;
      if (!/^(data:|blob:)/.test(url)) {
        const fid = driveId(url);
        const pid = projectId || state.current?.id;
        if (!fid || !pid) return null;
        const r = await api('getFileData', { projectId: pid, fileId: fid });
        src = `data:${r.mimeType || 'image/jpeg'};base64,${r.base64}`;
      }
      imgCache[url] = await loadImage(src);
      return imgCache[url];
    }
    const photoUrl = (o) => fileImageUrl || o.origPhotoDrive || '';
    const discUrl = (o) => origDiscUrl || o.origDiscDrive || '';
    async function getBgImage(o) {
      try {
        if (o.bg === 'file') return await loadByUrl(photoUrl(o));
        if (o.bg === 'jacket') return await loadByUrl(state.current?.data?.jacketUrl || '');
      } catch (err) {
        toast('背景画像：' + err.message + '（グラデーションで表示します）', true);
      }
      return null;
    }
    async function getDiscImage(o) {
      try { return await loadByUrl(discUrl(o)); }
      catch (err) { toast('元のCDラベル：' + err.message, true); return null; }
    }

    /* ---------- 描画ヘルパー ---------- */
    const font = (o, size, weight) => { const f = FONTS[o.font] || FONTS.maru; return `${weight === 'mid' ? f.mid : f.bold} ${size}px "${f.fam}", "Hiragino Sans", "Meiryo", sans-serif`; };
    function fit(ctx, text, maxW, size, o, weight = 'bold', min = size * 0.45) {
      let s = size;
      ctx.font = font(o, s, weight);
      while (ctx.measureText(text).width > maxW && s > min) { s *= 0.94; ctx.font = font(o, s, weight); }
      let t = text;
      if (ctx.measureText(t).width > maxW) {
        while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
        t += '…';
      }
      return { text: t, size: s };
    }
    function hexA(hex, a) {
      const h = hex.replace('#', ''); const n = parseInt(h.length === 3 ? h.split('').map(x => x + x).join('') : h, 16);
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }
    function drawCover(ctx, img, x, y, w, h) {
      const r = Math.max(w / img.width, h / img.height);
      const iw = img.width * r, ih = img.height * r;
      ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
    }
    function drawBg(ctx, w, h, o, img, extraDim = 0) {
      if (img) {
        drawCover(ctx, img, 0, 0, w, h);
        const a = Math.min(0.85, o.dim + extraDim);
        if (a > 0) { ctx.fillStyle = `rgba(0,0,0,${a})`; ctx.fillRect(0, 0, w, h); }
        return;
      }
      if (o.bg === 'solid') { ctx.fillStyle = o.c1; ctx.fillRect(0, 0, w, h); return; }
      let g;
      if (o.template === 'retro') { g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) / 1.6); }
      else g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, o.c1); g.addColorStop(1, o.c2);
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    }
    function arcText(ctx, text, cx, cy, r, centerAngle, bottom) {
      const widths = [...text].map(ch => ctx.measureText(ch).width);
      const total = widths.reduce((a, b) => a + b, 0) / r;
      let ang = bottom ? centerAngle + total / 2 : centerAngle - total / 2;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      [...text].forEach((ch, i) => {
        const a = widths[i] / r;
        const mid = bottom ? ang - a / 2 : ang + a / 2;
        ctx.save();
        ctx.translate(cx + r * Math.cos(mid), cy + r * Math.sin(mid));
        ctx.rotate(bottom ? mid - Math.PI / 2 : mid + Math.PI / 2);
        ctx.fillText(ch, 0, 0);
        ctx.restore();
        ang = bottom ? ang - a : ang + a;
      });
    }
    function fitArc(ctx, text, r, maxAngle, size, o, weight) {
      let s = size; ctx.font = font(o, s, weight);
      while (ctx.measureText(text).width / r > maxAngle && s > size * 0.4) { s *= 0.94; ctx.font = font(o, s, weight); }
      return s;
    }
    function shadowOn(ctx, on) {
      ctx.shadowColor = on ? 'rgba(0,0,0,.55)' : 'transparent';
      ctx.shadowBlur = on ? mm(0.8) : 0;
    }

    /* ---------- 盤面ラベル ---------- */
    function drawDisc(cv, o, img, origImg) {
      const D = Math.round(mm(o.outer)); cv.width = D; cv.height = D;
      const ctx = cv.getContext('2d');
      const c = D / 2, R = D / 2, rh = mm(o.hole / 2), Rmm = o.outer / 2;
      ctx.clearRect(0, 0, D, D);
      ctx.save();
      ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2);
      if (rh > 0) ctx.arc(c, c, rh, 0, Math.PI * 2, true);
      ctx.clip();
      if (origImg) {
        // 元のCDラベル写真（切り抜き済みの正方形）をそのまま全面に
        ctx.drawImage(origImg, 0, 0, D, D);
        if (o.discNoText) {
          ctx.restore();
          ctx.lineWidth = mm(0.12); ctx.strokeStyle = '#9aa0a6';
          ctx.beginPath(); ctx.arc(c, c, R - mm(0.06), 0, Math.PI * 2); ctx.stroke();
          if (rh > 0) { ctx.beginPath(); ctx.arc(c, c, rh, 0, Math.PI * 2); ctx.stroke(); }
          return;
        }
        if (o.dim > 0) { ctx.fillStyle = `rgba(0,0,0,${o.dim})`; ctx.fillRect(0, 0, D, D); }
        img = origImg;   // 文字に影を付けるため「画像あり」として扱う
      } else {
        drawBg(ctx, D, D, o, img);
      }

      // 飾り
      ctx.lineWidth = mm(0.3);
      if (o.template === 'simple') {
        ctx.strokeStyle = hexA(o.text, 0.35); ctx.beginPath(); ctx.arc(c, c, R - mm(3), 0, Math.PI * 2); ctx.stroke();
      } else if (o.template === 'classic') {
        ctx.fillStyle = hexA(o.c2, img ? 0.85 : 1);
        ctx.beginPath(); ctx.arc(c, c, R, 0, Math.PI * 2); ctx.arc(c, c, R - mm(8), 0, Math.PI * 2, true); ctx.fill();
        ctx.strokeStyle = hexA(o.text, 0.6); ctx.beginPath(); ctx.arc(c, c, R - mm(8.6), 0, Math.PI * 2); ctx.stroke();
      } else if (o.template === 'retro') {
        ctx.lineWidth = mm(0.15); ctx.strokeStyle = hexA(o.text, 0.09);
        for (let r = rh + mm(5); r < R - mm(1.5); r += mm(1.1)) { ctx.beginPath(); ctx.arc(c, c, r, 0, Math.PI * 2); ctx.stroke(); }
      } else if (o.template === 'photo' && img) {
        const g = ctx.createRadialGradient(c, c, R * 0.35, c, c, R);
        g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.45)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, D, D);
      }
      if (rh > 0) { ctx.lineWidth = mm(0.4); ctx.strokeStyle = hexA(o.text, 0.3); ctx.beginPath(); ctx.arc(c, c, rh + mm(1.6), 0, Math.PI * 2); ctx.stroke(); }

      // 文字
      ctx.fillStyle = o.text; shadowOn(ctx, !!img);
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      const chord = (ymm, margin = 6) => 2 * Math.sqrt(Math.max(0, Rmm * Rmm - ymm * ymm)) - margin * 2;
      const holeMm = o.hole / 2;
      if (o.template === 'retro') {
        if (o.catch) { ctx.font = font(o, mm(3), 'mid'); fitArc(ctx, o.catch, R - mm(6), Math.PI * 0.8, mm(3), o, 'mid'); arcText(ctx, o.catch, c, c, R - mm(5.5), -Math.PI / 2, false); }
        const ts = fitArc(ctx, o.title || ' ', R - mm(13), Math.PI * 0.85, mm(8), o, 'bold'); ctx.font = font(o, ts, 'bold');
        arcText(ctx, o.title, c, c, R - mm(12.5), -Math.PI / 2, false);
        if (o.sub) { const ss = fitArc(ctx, o.sub, R - mm(20), Math.PI * 0.7, mm(4), o, 'mid'); ctx.font = font(o, ss, 'mid'); arcText(ctx, o.sub, c, c, R - mm(20), -Math.PI / 2, false); }
      } else {
        const top = -Math.max(holeMm, 8);
        const yTitle = Math.min(-31, top - 10);
        if (o.catch) { const f1 = fit(ctx, o.catch, mm(chord(yTitle - 11, 10)), mm(3.2), o, 'mid'); ctx.font = font(o, f1.size, 'mid'); ctx.fillText(f1.text, c, c + mm(yTitle - 10.5)); }
        const f2 = fit(ctx, o.title || ' ', mm(chord(yTitle - 4, 8)), mm(8.5), o, 'bold'); ctx.font = font(o, f2.size, 'bold'); ctx.fillText(f2.text, c, c + mm(yTitle));
        if (o.sub) { const f3 = fit(ctx, o.sub, mm(chord(yTitle + 8, 8)), mm(4.2), o, 'mid'); ctx.font = font(o, f3.size, 'mid'); ctx.fillText(f3.text, c, c + mm(yTitle + 8)); }
      }

      // 曲目（穴の下側）
      const list = tracks();
      if (o.tracksOnDisc && list.length) {
        const topMm = Math.max(holeMm, 6) + 4.5;
        const botMm = Rmm - (o.template === 'classic' ? 11 : 9);
        const cols = list.length > 8 ? 2 : 1;
        const rows = Math.ceil(list.length / cols);
        const lh = Math.min(3.6, (botMm - topMm) / rows);
        if (lh >= 1.9) {
          const fs = mm(lh * 0.74);
          ctx.font = font(o, fs, 'mid'); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          // 一番下の行でも円からはみ出さない幅で、全行の左端をそろえる
          const half = Math.sqrt(Math.max(0, Rmm * Rmm - (topMm + lh * rows + 0.5) ** 2)) - 4;
          list.forEach((t, i) => {
            const col = Math.floor(i / rows), row = i % rows;
            const y = topMm + lh * (row + 0.85);
            const colW = cols === 1 ? half * 2 : half - 1.5;
            const left = cols === 1 ? -half : (col === 0 ? -half : 1.5);
            const f = fit(ctx, `${t.no}. ${t.title}`, mm(colW), fs, o, 'mid', fs * 0.7);
            ctx.font = font(o, f.size, 'mid');
            ctx.fillText(f.text, c + mm(left), c + mm(y));
          });
        } else {
          ctx.font = font(o, mm(3), 'mid'); ctx.textAlign = 'center';
          ctx.fillText(`全${list.length}曲 ${totalTime(list)}`, c, c + mm(topMm + 5));
        }
      }
      // 下の文字（円弧）
      if (o.footer) {
        const r = o.template === 'classic' ? R - mm(4) : R - mm(4.6);
        const fs = fitArc(ctx, o.footer, r, Math.PI * 0.75, mm(2.8), o, 'mid');
        ctx.font = font(o, fs, 'mid'); arcText(ctx, o.footer, c, c, r, Math.PI / 2, true);
      }
      ctx.restore();
      // 切り取り線
      shadowOn(ctx, false);
      ctx.lineWidth = mm(0.12); ctx.strokeStyle = '#9aa0a6';
      ctx.beginPath(); ctx.arc(c, c, R - mm(0.06), 0, Math.PI * 2); ctx.stroke();
      if (rh > 0) { ctx.beginPath(); ctx.arc(c, c, rh, 0, Math.PI * 2); ctx.stroke(); }
    }

    /* ---------- ジャケット表 120×120 ---------- */
    function drawFront(cv, o, img) {
      const W = Math.round(mm(120)); cv.width = W; cv.height = W;
      const ctx = cv.getContext('2d');
      drawBg(ctx, W, W, o, img);
      if (img) {
        const g = ctx.createLinearGradient(0, W * 0.5, 0, W);
        g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, W);
      } else if (o.template === 'retro') {
        ctx.lineWidth = mm(0.15); ctx.strokeStyle = hexA(o.text, 0.1);
        for (let r = mm(8); r < mm(46); r += mm(1.1)) { ctx.beginPath(); ctx.arc(W / 2, mm(48), r, 0, Math.PI * 2); ctx.stroke(); }
        ctx.fillStyle = hexA(o.c2, 0.9); ctx.beginPath(); ctx.arc(W / 2, mm(48), mm(14), 0, Math.PI * 2); ctx.fill();
      } else if (o.template === 'classic') {
        ctx.strokeStyle = hexA(o.text, 0.7); ctx.lineWidth = mm(0.6); ctx.strokeRect(mm(6), mm(6), W - mm(12), W - mm(12));
        ctx.lineWidth = mm(0.2); ctx.strokeRect(mm(7.5), mm(7.5), W - mm(15), W - mm(15));
      } else {
        ctx.fillStyle = hexA(o.text, 0.1);
        ctx.beginPath(); ctx.arc(W * 0.78, W * 0.3, mm(30), 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(W * 0.78, W * 0.3, mm(9), 0, Math.PI * 2); ctx.fillStyle = hexA(o.c1, 0.6); ctx.fill();
      }
      ctx.fillStyle = o.text; shadowOn(ctx, !!img); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      if (o.catch) { const f = fit(ctx, o.catch, mm(100), mm(4.6), o, 'mid'); ctx.font = font(o, f.size, 'mid'); ctx.fillText(f.text, W / 2, mm(17)); }
      const f2 = fit(ctx, o.title || ' ', mm(104), mm(12), o, 'bold'); ctx.font = font(o, f2.size, 'bold'); ctx.fillText(f2.text, W / 2, mm(93));
      if (o.sub) { const f3 = fit(ctx, o.sub, mm(100), mm(5.6), o, 'mid'); ctx.font = font(o, f3.size, 'mid'); ctx.fillText(f3.text, W / 2, mm(104)); }
      shadowOn(ctx, false);
      ctx.lineWidth = mm(0.12); ctx.strokeStyle = '#9aa0a6'; ctx.strokeRect(0, 0, W, W);
    }

    /* ---------- 裏ジャケット 151×118（背表紙 6.5mm×2） ---------- */
    function drawBack(cv, o, img) {
      const W = Math.round(mm(151)), H = Math.round(mm(118));
      cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d');
      drawBg(ctx, W, H, o, img, img ? 0.3 : 0);
      // 背表紙
      ctx.fillStyle = hexA(o.c2, img ? 0.9 : 1);
      ctx.fillRect(0, 0, mm(6.5), H); ctx.fillRect(W - mm(6.5), 0, mm(6.5), H);
      const spine = [o.title, o.sub].filter(Boolean).join('　／　');
      ctx.fillStyle = o.text; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      [mm(3.25), W - mm(3.25)].forEach(x => {
        ctx.save(); ctx.translate(x, H / 2); ctx.rotate(Math.PI / 2);
        const f = fit(ctx, spine || ' ', mm(108), mm(3.6), o, 'bold'); ctx.font = font(o, f.size, 'bold'); ctx.fillText(f.text, 0, 0);
        ctx.restore();
      });
      // 本体
      shadowOn(ctx, !!img);
      const L = mm(14), Rt = W - mm(14);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = o.text;
      const f1 = fit(ctx, o.title || ' ', Rt - L, mm(6.2), o, 'bold'); ctx.font = font(o, f1.size, 'bold'); ctx.fillText(f1.text, L, mm(15));
      if (o.sub) { const f = fit(ctx, o.sub, Rt - L, mm(3.6), o, 'mid'); ctx.font = font(o, f.size, 'mid'); ctx.fillText(f.text, L, mm(21.5)); }
      ctx.strokeStyle = hexA(o.text, 0.5); ctx.lineWidth = mm(0.25);
      ctx.beginPath(); ctx.moveTo(L, mm(25)); ctx.lineTo(Rt, mm(25)); ctx.stroke();

      const list = tracks();
      if (list.length) {
        const cols = list.length > 14 ? 2 : 1;
        const rows = Math.ceil(list.length / cols);
        const lh = Math.min(6, 72 / rows);
        const fs = mm(Math.min(3.8, lh * 0.62));
        const colW = (Rt - L - (cols - 1) * mm(6)) / cols;
        list.forEach((t, i) => {
          const col = Math.floor(i / rows), row = i % rows;
          const x0 = L + col * (colW + mm(6)), x1 = x0 + colW;
          const y = mm(31 + lh * (row + 0.8));
          ctx.font = font(o, fs, 'mid');
          ctx.textAlign = 'right'; ctx.fillText(String(t.no), x0 + mm(5), y);
          ctx.fillText(t.time, x1, y);
          ctx.textAlign = 'left';
          const f = fit(ctx, t.title, colW - mm(8) - mm(14), fs, o, 'mid', fs * 0.7);
          ctx.font = font(o, f.size, 'mid'); ctx.fillText(f.text, x0 + mm(8), y);
        });
      }
      ctx.font = font(o, mm(2.8), 'mid'); ctx.textAlign = 'left';
      const tt = totalTime(list);
      ctx.fillText(`${list.length}曲${tt ? '　合計 ' + tt : ''}`, L, mm(109));
      ctx.textAlign = 'right';
      ctx.fillText([o.footer, '私的利用のための複製です'].filter(Boolean).join('　・　'), Rt, mm(109));
      shadowOn(ctx, false);
      // 折り線・切り取り線
      ctx.setLineDash([mm(1), mm(1)]); ctx.strokeStyle = '#9aa0a6'; ctx.lineWidth = mm(0.12);
      [mm(6.5), W - mm(6.5)].forEach(x => { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); });
      ctx.setLineDash([]); ctx.strokeRect(0, 0, W, H);
    }

    /* ---------- 描画まとめ ---------- */
    async function render() {
      const o = readForm();
      const f = FONTS[o.font] || FONTS.maru;
      const sample = [o.title, o.sub, o.catch, o.footer, ...tracks().map(t => t.title)].join('') + '0123456789曲合計';
      try {
        await Promise.all([document.fonts.load(`${f.bold} 40px "${f.fam}"`, sample), document.fonts.load(`${f.mid} 40px "${f.fam}"`, sample)]);
      } catch {}
      const img = (o.bg === 'jacket' || o.bg === 'file') ? await getBgImage(o) : null;
      const origImg = o.discBg === 'original' ? await getDiscImage(o) : null;
      drawDisc($('#lbDisc'), o, img, origImg);
      drawFront($('#lbFront'), o, img);
      drawBack($('#lbBack'), o, img);
      lastCanvas = { disc: $('#lbDisc'), front: $('#lbFront'), back: $('#lbBack') };
      return o;
    }
    function schedule(ms = 200) { clearTimeout(renderTimer); renderTimer = setTimeout(() => render().catch(e => toast(e.message, true)), ms); }

    /* ---------- イベント ---------- */
    $('#lbPalettes').innerHTML = PALETTES.map((p, i) =>
      `<button type="button" data-pal="${i}"><span class="sw" style="background:linear-gradient(135deg,${p.c1},${p.c2});border:1px solid ${p.text}"></span>${esc(p.name)}</button>`).join('');
    $('#lbPalettes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pal]'); if (!b) return;
      const p = PALETTES[Number(b.dataset.pal)];
      F('C1').value = p.c1; F('C2').value = p.c2; F('Text').value = p.text;
      if (F('Bg').value === 'solid') F('Bg').value = 'gradient';
      schedule(0);
    });
    const pane = $('[data-main-pane="label"]');
    pane.addEventListener('input', (e) => { if (e.target.closest('.label-form') && !e.target.closest('.crop-box')) schedule(); });
    pane.addEventListener('change', (e) => {
      if (e.target.closest('.crop-box') || e.target.type === 'file') return;
      if (e.target.id === 'lbBg' && F('Bg').value === 'jacket' && !state.current?.data?.jacketUrl) toast('このCDにはジャケット画像が登録されていません', true);
      if (e.target.id === 'lbBg' && F('Bg').value === 'file' && !photoUrl(readForm())) toast('上の「🖼️ 元写真」から写真を取り込んでください', true);
      if (e.target.id === 'lbDiscBg' && F('DiscBg').value === 'original' && !discUrl(readForm())) toast('上の「💿 元のCDラベルの写真」から取り込んでください', true);
      if (e.target.closest('.label-form')) schedule(0);
    });

    /* ---------- 写真の取り込み・縮小 ---------- */
    function readFileAsDataUrl(file) {
      return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(file); });
    }
    async function downscale(src, max, type = 'image/jpeg', q = 0.9) {
      const im = await loadImage(src);
      const r = Math.min(1, max / Math.max(im.width, im.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(im.width * r); cv.height = Math.round(im.height * r);
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      return cv.toDataURL(type, q);
    }
    function renderThumbs() {
      const o = readForm();
      const d = discUrl(o), ph = photoUrl(o);
      const show = (u) => /^(data:|blob:)/.test(u) ? u : (u && driveId(u) ? `https://drive.google.com/thumbnail?id=${driveId(u)}&sz=w300` : '');
      $('#lbOrigThumbs').innerHTML =
        (d ? `<figure><img class="round" src="${esc(show(d))}" alt=""><figcaption>元のCDラベル${origDiscUrl ? '（未保存）' : ''}</figcaption></figure>` : '') +
        (ph ? `<figure><img src="${esc(show(ph))}" alt=""><figcaption>元写真${fileImageUrl ? '（未保存）' : ''}</figcaption></figure>` : '');
      $('#lbReadPhotoBtn').hidden = !ph;
    }

    // 元写真（ジャケット・歌詞カード等）
    F('File').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      loading(true, '写真を読み込んでいます…');
      try {
        fileImageUrl = await downscale(await readFileAsDataUrl(file), 2400, 'image/jpeg', 0.9);
        F('Bg').value = 'file';
        renderThumbs(); schedule(0);
        toast('元写真をジャケットの背景にしました。「✨ 文字をAIで読み取る」で曲名も読み取れます');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    /* ---------- 元のCDラベル写真の切り抜き ---------- */
    const crop = { img: null, cx: 0, cy: 0, r: 0, aspect: 1, angle: 0, scale: 1 };
    const cropCv = $('#lbCropCanvas');
    function cropReset() {
      const im = crop.img; if (!im) return;
      crop.cx = im.width / 2; crop.cy = im.height / 2;
      crop.r = Math.min(im.width, im.height) * 0.45; crop.aspect = 1; crop.angle = 0;
      syncCropSliders();
    }
    function syncCropSliders() {
      const base = Math.min(crop.img.width, crop.img.height) / 2;
      F('CropSize').value = Math.round(crop.r / base * 100);
      F('CropAspect').value = Math.round(crop.aspect * 100);
      F('CropRot').value = Math.round(crop.angle * 180 / Math.PI);
      drawCrop();
    }
    function cropFilter() {
      return `brightness(${F('CropBright').value}%) contrast(${F('CropContrast').value}%) saturate(${F('CropSat').value}%)`;
    }
    function drawCrop() {
      const im = crop.img; if (!im) return;
      const maxW = 900;
      crop.scale = Math.min(1, maxW / im.width);
      cropCv.width = Math.round(im.width * crop.scale); cropCv.height = Math.round(im.height * crop.scale);
      const ctx = cropCv.getContext('2d'), k = crop.scale;
      ctx.filter = cropFilter();
      ctx.drawImage(im, 0, 0, cropCv.width, cropCv.height);
      ctx.filter = 'none';
      // 円の外側を暗く
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, cropCv.width, cropCv.height);
      ctx.ellipse(crop.cx * k, crop.cy * k, crop.r * k, crop.r * crop.aspect * k, crop.angle, 0, Math.PI * 2, true);
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fill('evenodd');
      ctx.restore();
      ctx.lineWidth = 2; ctx.strokeStyle = '#ffcf33';
      ctx.beginPath(); ctx.ellipse(crop.cx * k, crop.cy * k, crop.r * k, crop.r * crop.aspect * k, crop.angle, 0, Math.PI * 2); ctx.stroke();
      // 中心と穴の目安
      ctx.setLineDash([5, 4]);
      const hr = crop.r * (Number(F('Hole').value) || 41) / (Number(F('Outer').value) || 116);
      ctx.beginPath(); ctx.ellipse(crop.cx * k, crop.cy * k, hr * k, hr * crop.aspect * k, crop.angle, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(crop.cx * k - 8, crop.cy * k); ctx.lineTo(crop.cx * k + 8, crop.cy * k);
      ctx.moveTo(crop.cx * k, crop.cy * k - 8); ctx.lineTo(crop.cx * k, crop.cy * k + 8); ctx.stroke();
      // 上方向の目印
      ctx.save(); ctx.translate(crop.cx * k, crop.cy * k); ctx.rotate(crop.angle);
      ctx.fillStyle = '#ffcf33'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('▲上', 0, -crop.r * crop.aspect * k + 18); ctx.restore();
    }
    function cropToDataUrl(size = 1400) {
      const cv = document.createElement('canvas'); cv.width = size; cv.height = size;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); ctx.clip();
      ctx.translate(size / 2, size / 2);
      ctx.scale(size / (2 * crop.r), size / (2 * crop.r * crop.aspect));
      ctx.rotate(-crop.angle);
      ctx.translate(-crop.cx, -crop.cy);
      ctx.filter = cropFilter();
      ctx.drawImage(crop.img, 0, 0);
      ctx.restore();
      return cv.toDataURL('image/jpeg', 0.92);
    }

    F('OrigDiscFile').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      loading(true, '写真を読み込んでいます…');
      try {
        origDiscRaw = await downscale(await readFileAsDataUrl(file), 2400, 'image/jpeg', 0.92);
        crop.img = await loadImage(origDiscRaw);
        ['CropBright', 'CropContrast', 'CropSat'].forEach(id => { F(id).value = 100; });
        cropReset();
        F('CropBox').hidden = false;
        F('CropBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast('黄色い円をCDの縁に合わせてください（「✨ AIで円を見つける」も使えます）');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    // ドラッグで移動・ホイールで拡大縮小
    let drag = null;
    cropCv.addEventListener('pointerdown', (e) => { if (!crop.img) return; cropCv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, cx: crop.cx, cy: crop.cy }; });
    cropCv.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = crop.scale * (cropCv.getBoundingClientRect().width / cropCv.width);
      crop.cx = drag.cx + (e.clientX - drag.x) / k; crop.cy = drag.cy + (e.clientY - drag.y) / k;
      drawCrop();
    });
    cropCv.addEventListener('pointerup', () => { drag = null; });
    cropCv.addEventListener('pointercancel', () => { drag = null; });
    cropCv.addEventListener('wheel', (e) => {
      if (!crop.img) return; e.preventDefault();
      crop.r *= e.deltaY < 0 ? 1.02 : 0.98; syncCropSliders();
    }, { passive: false });
    F('CropSize').addEventListener('input', () => { crop.r = Math.min(crop.img.width, crop.img.height) / 2 * Number(F('CropSize').value) / 100; drawCrop(); });
    F('CropAspect').addEventListener('input', () => { crop.aspect = Number(F('CropAspect').value) / 100; drawCrop(); });
    F('CropRot').addEventListener('input', () => { crop.angle = Number(F('CropRot').value) * Math.PI / 180; drawCrop(); });
    ['CropBright', 'CropContrast', 'CropSat'].forEach(id => F(id).addEventListener('input', drawCrop));
    F('CropResetBtn').addEventListener('click', cropReset);
    F('CropOkBtn').addEventListener('click', () => {
      if (!crop.img) return;
      origDiscUrl = cropToDataUrl(1400);
      F('DiscBg').value = 'original';
      F('DiscNoText').checked = true;
      renderThumbs(); schedule(0);
      toast('元のCDラベルを盤面にしました。文字を重ねたい場合は「盤面に文字を重ねない」のチェックを外してください');
    });

    /* ---------- AIで読み取り（画像＋テキスト） ---------- */
    async function aiVision(dataUrl, prompt) {
      const small = await downscale(dataUrl, 1600, 'image/jpeg', 0.85);
      const b64 = small.split(',')[1];
      const { model } = resolveModel('analysis');
      const body = {
        systemInstruction: { parts: [{ text: SYSTEM_BASE + '\n出力はJSONのみ。読み取れない項目は空文字や空配列にし、推測で曲名を作らないこと。' }] },
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: b64 } }, { text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.2, thinkingConfig: { thinkingLevel: $('#thinkingSelect').value || 'medium' } }
      };
      const res = await geminiRaw(model, body, CFG.FALLBACK_MODEL);
      const text = (res.data?.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
      return JSON.parse(text.replace(/^```json|```$/g, '').trim());
    }
    const TEXT_SPEC = '"title":"CD・アルバムのタイトル","artist":"アーティスト・演奏者","tracks":[{"title":"曲名","time":"m:ss（書いてあれば）"}],"other":"その他の主な文字（年・レーベル名など）"';
    let lastRead = null;
    function showRead(j) {
      lastRead = j;
      const tr = (j.tracks || []).filter(t => t && t.title);
      $('#lbReadResult').innerHTML =
        `<p class="kv">タイトル：<b>${esc(j.title || '（読み取れず）')}</b></p>` +
        `<p class="kv">アーティスト：<b>${esc(j.artist || '（読み取れず）')}</b></p>` +
        (tr.length ? `<ol>${tr.map(t => `<li>${esc(t.title)}${t.time ? `　<small>${esc(t.time)}</small>` : ''}</li>`).join('')}</ol>` : '<p class="kv">曲名：（読み取れませんでした）</p>') +
        (j.other ? `<p class="kv">その他：${esc(j.other)}</p>` : '');
      $('#lbReadApplyTracks').disabled = !tr.length || !state.current?.isOwner;
      F('ReadBox').hidden = false;
    }

    F('CropAiBtn').addEventListener('click', async () => {
      if (!crop.img) return;
      loading(true, 'AIが写真を見ています…');
      try {
        const j = await aiVision(origDiscRaw,
          'CDの盤面（レーベル面）の写真です。次をJSONで返してください。\n' +
          '{"disc":{"cx":円盤の中心X(画像の幅に対する0〜1),"cy":中心Y(高さに対する0〜1),"rx":横の半径(幅に対する0〜1),"ry":縦の半径(高さに対する0〜1),"angle":文字が正しく読める向きにするための回転角度(度・時計回り)},' + TEXT_SPEC + '}');
        const d = j.disc || {};
        const W = crop.img.width, H = crop.img.height;
        if (d.cx > 0 && d.cx < 1 && d.cy > 0 && d.cy < 1 && d.rx > 0.05) {
          crop.cx = d.cx * W; crop.cy = d.cy * H;
          crop.r = d.rx * W;
          const ry = (d.ry > 0.05 ? d.ry : d.rx * W / H) * H;
          crop.aspect = Math.max(0.6, Math.min(1.4, ry / crop.r));
          crop.angle = (Number(d.angle) || 0) * Math.PI / 180;
          syncCropSliders();
        } else toast('円の位置は読み取れませんでした。手動で合わせてください', true);
        showRead(j);
        toast('円の位置と文字を読み取りました。ずれていたら調整してください');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    $('#lbReadPhotoBtn').addEventListener('click', async () => {
      const src = photoUrl(readForm());
      if (!src) return;
      loading(true, 'AIが写真の文字を読み取っています…');
      try {
        const img = await loadByUrl(src);
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
        cv.getContext('2d').drawImage(img, 0, 0);
        const j = await aiVision(cv.toDataURL('image/jpeg', 0.9),
          'CDのジャケット・裏ジャケット・歌詞カードなどの写真です。写っている文字を読み取り、次のJSONで返してください。曲目は曲順どおりに。\n{' + TEXT_SPEC + '}');
        showRead(j);
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    $('#lbReadApplyLabel').addEventListener('click', () => {
      if (!lastRead) return;
      writeForm({ title: lastRead.title || undefined, sub: lastRead.artist || undefined });
      schedule(0); toast('ラベルの文字に反映しました');
    });
    $('#lbReadApplyTracks').addEventListener('click', async () => {
      const tr = (lastRead?.tracks || []).filter(t => t && t.title);
      if (!tr.length || !state.current?.isOwner) return;
      const cur = state.current.data.tracks || [];
      if (!confirm(`読み取った${tr.length}曲の曲名で、曲目リストを上書きします。よろしいですか？\n（時間は、今の曲目に入っている時間を優先します）`)) return;
      const artist = state.current.data.artist || lastRead.artist || '';
      const n = Math.max(cur.length, tr.length);
      const next = [];
      for (let i = 0; i < n; i++) {
        const a = cur[i] || {}, b = tr[i] || {};
        next.push({ title: b.title || a.title || '', artist: a.artist || artist, time: a.time || b.time || '' });
      }
      state.current.data.tracks = next;
      if (!state.current.data.artist && lastRead.artist) state.current.data.artist = lastRead.artist;
      renderEditor();
      const ok = await saveCurrent(true);
      schedule(0);
      toast(ok ? '曲目リストに反映して保存しました' : '曲目リストに反映しました（保存に失敗しました）', !ok);
    });
    $('#lbFromProject').addEventListener('click', () => {
      const d = defaultsFromProject();
      writeForm({ title: d.title, sub: d.sub, footer: d.footer });
      schedule(0);
    });

    $('#lbAiBtn').addEventListener('click', async () => {
      if (!state.current) return toast('先にCDを開いてください', true);
      loading(true, 'AIがラベルの文案と配色を考えています…');
      try {
        const d = state.current.data || {};
        const list = tracks().map(t => t.title).slice(0, 30).join('、');
        const text = await askGemini({
          task: 'chat', json: true,
          system: '出力はJSONのみ。色は#RRGGBB形式。文字色は背景とのコントラストを十分にとること。',
          prompt: `CDラベルのデザイン案を1つ提案してください。\n` +
            `出力形式: {"title":"タイトル(20字以内)","sub":"サブタイトル(20字以内)","catch":"キャッチコピー(15字以内)","footer":"盤面下の短い言葉(20字以内)","c1":"#","c2":"#","text":"#","template":"simple|classic|photo|retro","font":"maru|mincho|gothic"}\n\n` +
            `CDタイトル: ${state.current.title}\nアーティスト: ${d.artist || ''}\n曲目: ${list || '未入力'}\nレーベルメモ: ${d.labelMemo || 'なし'}\nメモ: ${d.notes || 'なし'}`
        });
        const j = JSON.parse(text.replace(/^```json|```$/g, '').trim());
        const hex = (v) => /^#[0-9a-f]{6}$/i.test(v || '') ? v : undefined;
        writeForm({
          title: j.title || undefined, sub: j.sub || undefined, catch: j.catch || '', footer: j.footer || undefined,
          c1: hex(j.c1), c2: hex(j.c2), text: hex(j.text),
          template: ['simple', 'classic', 'photo', 'retro'].includes(j.template) ? j.template : undefined,
          font: ['maru', 'mincho', 'gothic'].includes(j.font) ? j.font : undefined
        });
        if (F('Bg').value === 'solid') F('Bg').value = 'gradient';
        schedule(0);
        toast('AIの提案を反映しました。気に入らない所は自由に直してください');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    /* ---------- 取り込んだ写真をDriveへ（次回も使えるように） ---------- */
    async function uploadOriginals() {
      const lb = (state.current.data.label = Object.assign(state.current.data.label || {}, readForm()));
      const up = async (dataUrl, name) => {
        const r = await api('uploadFile', { projectId: state.current.id, kind: 'jacket', name, mimeType: 'image/jpeg', base64: dataUrl.split(',')[1] });
        return r.file.url;
      };
      const stamp = Date.now().toString(36);
      if (origDiscUrl) {
        const url = await up(origDiscUrl, `元のCDラベル_${stamp}.jpg`);
        imgCache[url] = imgCache[origDiscUrl] || await loadImage(origDiscUrl);
        lb.origDiscDrive = url; origDiscUrl = '';
      }
      if (fileImageUrl) {
        const url = await up(fileImageUrl, `元写真_${stamp}.jpg`);
        imgCache[url] = imgCache[fileImageUrl] || await loadImage(fileImageUrl);
        lb.origPhotoDrive = url; fileImageUrl = '';
      }
    }

    /* ---------- 設定をCDに保存 ---------- */
    async function saveSettings(silent) {
      if (!state.current?.isOwner) return false;
      state.current.data.label = Object.assign(state.current.data.label || {}, readForm());
      if (!state.current.id) return saveCurrent(true);
      return saveCurrent(true).then(ok => { if (ok && !silent) toast('ラベルの設定をCDに保存しました'); return ok; });
    }

    /* ---------- PNG保存 ---------- */
    const baseName = () => safeFile(readForm().title || state.current?.title || 'CD');
    function safeFile(s) { return String(s).replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 50) || 'CD'; }
    function canvasBlob(cv) { return new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('画像を作れませんでした')), 'image/png')); }

    $('#lbPngBtn').addEventListener('click', async () => {
      loading(true, '画像を作っています…');
      try {
        await render();
        const items = [['disc', '盤面'], ['front', 'ジャケット表'], ['back', '裏ジャケット']];
        for (const [k, name] of items) {
          const blob = await canvasBlob(lastCanvas[k]);
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
          a.download = `${baseName()}_${name}.png`; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          await new Promise(r => setTimeout(r, 600));
        }
        toast('3枚の画像（300dpi）を保存しました');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    /* ---------- Driveに保存 ---------- */
    /* ---------- 保存したラベル（Drive／パソコン）を開いて選んで印刷 ---------- */
    const KIND_NAME = { disc: '💿 盤面', front: '📘 ジャケット表', back: '📗 裏ジャケット' };
    let localLabels = [];                 // パソコンから開いたラベル画像 {id,name,src,kind,local:true}
    const selected = new Set();
    const qtys = {};
    function kindFromName(name) {
      const n = String(name || '');
      if (/盤面|disc/i.test(n)) return 'disc';
      if (/裏|back/i.test(n)) return 'back';
      if (/表|front|jacket/i.test(n)) return 'front';
      return '';
    }
    let scope = 'this';                   // 'this'：このCD ／ 'all'：Driveのすべてのラベル
    let allLabels = [];
    let allLoaded = false;
    function savedItems() {
      if (scope === 'all') {
        return [...localLabels, ...allLabels.map(f => ({
          id: 'a:' + f.projectId + ':' + (f.fileId || f.url), projectId: f.projectId, projectTitle: f.projectTitle,
          ownerName: f.ownerName, isMine: f.isMine, name: f.name, src: f.url, url: f.url,
          kind: f.kind || kindFromName(f.name), savedAt: f.savedAt || '', local: false
        }))];
      }
      const pid = state.current?.id;
      const drive = (state.current?.data?.labelFiles || []).map((f, i) => ({
        id: 'a:' + pid + ':' + (f.fileId || f.url || i), idx: i, projectId: pid, projectTitle: state.current?.title,
        isMine: !!state.current?.isOwner, name: f.name, src: f.url, kind: f.kind || kindFromName(f.name),
        savedAt: f.savedAt || '', url: f.url, local: false
      }));
      return [...localLabels, ...drive.reverse()];
    }
    async function loadAllLabels() {
      $('#lbSavedList').innerHTML = '<p class="hint">☁️ Googleドライブのラベルを読み込んでいます…</p>';
      try {
        const r = await api('listLabels');
        allLabels = r.labels || []; allLoaded = true;
      } catch (err) { toast(err.message, true); allLabels = []; }
      renderSaved();
    }
    $$('input[name="lbScope"]').forEach(rb => rb.addEventListener('change', () => {
      scope = rb.value;
      if (scope === 'all' && !allLoaded) loadAllLabels(); else renderSaved();
    }));
    $('#lbScopeReload').addEventListener('click', () => { if (scope === 'all') loadAllLabels(); else renderSaved(); });
    function thumbSrc(it) {
      if (/^(data:|blob:)/.test(it.src)) return it.src;
      const fid = driveId(it.src);
      return fid ? `https://drive.google.com/thumbnail?id=${fid}&sz=w240` : '';
    }
    function renderSaved() {
      const items = savedItems();
      const box = $('#lbSavedList');
      if (!items.length) {
        box.innerHTML = scope === 'all'
          ? '<p class="hint">Googleドライブに保存したラベルはまだありません。CDを開いて「☁️ Driveに保存」を押すと、ここに表示されます。</p>'
          : '<p class="hint">このCDで保存したラベルはまだありません。「☁️ Driveに保存」で保存するか、「すべてのCD」に切り替えてください。</p>';
      } else {
        let lastGroup = null;
        box.innerHTML = items.map(it => {
          const g = it.local ? '__local' : it.projectId;
          const head = (scope === 'all' && g !== lastGroup)
            ? `<div class="sv-group">${it.local ? '🖥️ パソコンから開いたラベル' : `💿 ${esc(it.projectTitle || '（無題）')}${it.isMine ? '' : `<small>（${esc(it.ownerName || '')}さんから共有）</small>`}`}</div>` : '';
          lastGroup = g;
          return head + `
          <div class="saved-item ${selected.has(it.id) ? 'on' : ''}">
            <label class="sv-check"><input type="checkbox" data-sv="${esc(it.id)}" ${selected.has(it.id) ? 'checked' : ''}>
              <img class="sv-th ${it.kind === 'disc' ? 'round' : ''}" src="${esc(thumbSrc(it))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"></label>
            <div class="sv-meta">
              <b>${KIND_NAME[it.kind] || '🏷️ ラベル'}</b>${it.local ? ' <span class="tag">パソコン</span>' : ''}
              <small title="${esc(it.name)}">${esc(it.name)}</small>
              ${it.savedAt ? `<small>${esc(fmtDate(it.savedAt))} 保存</small>` : ''}
            </div>
            <label class="sv-qty">枚数<input type="number" min="1" max="20" value="${qtys[it.id] || 1}" data-qty="${esc(it.id)}"></label>
            <div class="sv-btns">
              <button type="button" class="mini" data-svview="${esc(it.id)}" title="大きく表示">🔍</button>
              ${it.url ? `<a class="mini" href="${esc(it.url)}" target="_blank" rel="noopener" title="Driveで開く">↗</a>` : ''}
              ${(it.local || (scope === 'this' && state.current?.isOwner)) ? `<button type="button" class="mini" data-svdel="${esc(it.id)}" title="一覧から外す">✕</button>` : ''}
            </div>
          </div>`;
        }).join('');
      }
      updateSelCount();
    }
    function updateSelCount() {
      const items = savedItems().filter(it => selected.has(it.id));
      const n = items.reduce((a, it) => a + (qtys[it.id] || 1), 0);
      $('#lbSavedCount').textContent = items.length ? `${items.length}種類・${n}枚を選択中` : '';
      $('#lbSavedPrint').disabled = !items.length;
    }
    $('#lbSavedList').addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.sv) { t.checked ? selected.add(t.dataset.sv) : selected.delete(t.dataset.sv); t.closest('.saved-item').classList.toggle('on', t.checked); updateSelCount(); }
      if (t.dataset.qty) { qtys[t.dataset.qty] = Math.max(1, Math.min(20, Number(t.value) || 1)); updateSelCount(); }
    });
    $('#lbSavedList').addEventListener('click', async (e) => {
      const v = e.target.closest('[data-svview]'), d = e.target.closest('[data-svdel]');
      const items = savedItems();
      if (v) {
        const it = items.find(x => x.id === v.dataset.svview); if (!it) return;
        loading(true, '画像を開いています…');
        try {
          const im = await loadByUrl(it.src, it.projectId);
          $('#lbViewTitle').textContent = `${KIND_NAME[it.kind] || 'ラベル'}　${it.name}`;
          $('#lbViewImg').src = im.src;
          $('#lbViewInfo').textContent = `大きさ：${Math.round(im.width / S)}×${Math.round(im.height / S)}mm（${im.width}×${im.height}px）`;
          $('#lbViewDialog').showModal();
        } catch (err) { toast(err.message, true); }
        finally { loading(false); }
      }
      if (d) {
        const it = items.find(x => x.id === d.dataset.svdel); if (!it) return;
        if (it.local) { localLabels = localLabels.filter(x => x.id !== it.id); selected.delete(it.id); renderSaved(); return; }
        if (!confirm(`「${it.name}」を一覧から外しますか？\n（Google Drive上のファイルは削除されません）`)) return;
        state.current.data.labelFiles.splice(it.idx, 1);
        selected.delete(it.id);
        await saveCurrent(true);
        renderSaved();
      }
    });
    $('#lbSavedAll').addEventListener('click', () => { savedItems().forEach(it => selected.add(it.id)); renderSaved(); });
    $('#lbSavedNone').addEventListener('click', () => { selected.clear(); renderSaved(); });

    // パソコンのラベル画像（PNG保存したもの等）を開く
    $('#lbOpenPng').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []); e.target.value = '';
      for (const file of files) {
        try {
          const src = await readFileAsDataUrl(file);
          const im = await loadImage(src);
          let kind = kindFromName(file.name);
          if (!kind) {
            const ratio = im.width / im.height;
            if (Math.abs(ratio - 151 / 118) < 0.05) kind = 'back';
            else if (Math.abs(ratio - 1) < 0.03) {
              // 四隅が透明なら盤面（円形）
              const cv = document.createElement('canvas'); cv.width = 4; cv.height = 4;
              const cx = cv.getContext('2d'); cx.drawImage(im, 0, 0, 4, 4);
              kind = cx.getImageData(0, 0, 1, 1).data[3] < 40 ? 'disc' : 'front';
            } else kind = 'front';
          }
          const it = { id: 'l:' + Date.now() + Math.random().toString(36).slice(2, 6), name: file.name, src, kind, local: true };
          imgCache[src] = im;
          localLabels.push(it); selected.add(it.id);
        } catch (err) { toast(`「${file.name}」：${err.message}`, true); }
      }
      renderSaved();
      if (files.length) toast(`${files.length}個のラベル画像を開いて選択しました`);
    });

    $('#lbSavedPrint').addEventListener('click', async () => {
      const items = savedItems().filter(it => selected.has(it.id));
      if (!items.length) return toast('印刷するラベルを選んでください', true);
      loading(true, '印刷の準備をしています…（画像を読み込み中）');
      try {
        const list = [];
        for (const it of items) {
          const im = await loadByUrl(it.src, it.projectId);
          let w = im.width / S, h = im.height / S;
          // 規格サイズに丸める（PNGの画素数からの誤差を吸収）
          if (it.kind === 'disc') { const d = [116, 118, 120].reduce((a, b) => Math.abs(b - w) < Math.abs(a - w) ? b : a); w = h = d; }
          if (it.kind === 'front') { w = h = 120; }
          if (it.kind === 'back') { w = 151; h = 118; }
          for (let q = 0; q < (qtys[it.id] || 1); q++) list.push({ src: im.src, kind: it.kind || 'front', w, h });
        }
        await printItems(list, readForm());
      } catch (err) { loading(false); toast(err.message, true); }
    });

    /* ---------- A4 実寸印刷（共通） ---------- */
    async function printItems(list, o) {
      const tag = (src, x, y, w, h) => `<img src="${src}" style="left:${x}mm;top:${y}mm;width:${w}mm;height:${h}mm">`;
      const pages = [];
      // 盤面：1ページに「面数」ずつ
      const discs = list.filter(x => x.kind === 'disc');
      const centers = o.faces === 2 ? [148.5 - o.gap / 2, 148.5 + o.gap / 2] : [148.5];
      for (let i = 0; i < discs.length; i += centers.length) {
        pages.push(discs.slice(i, i + centers.length).map((d, k) =>
          tag(d.src, 105 + o.offX - d.w / 2, centers[k] + o.offY - d.h / 2, d.w, d.h)).join(''));
      }
      // ジャケット表・裏：1ページに上下2つ
      const others = list.filter(x => x.kind !== 'disc');
      const slotsY = [12, 150];
      for (let i = 0; i < others.length; i += 2) {
        pages.push(others.slice(i, i + 2).map((it, k) =>
          tag(it.src, (210 - it.w) / 2 + o.offX, slotsY[k] + o.offY, it.w, it.h)).join(''));
      }
      if (!pages.length) throw new Error('印刷するものがありません');
      const area = $('#printArea');
      area.innerHTML = pages.map(p => `<div class="print-page">${p}</div>`).join('');
      await Promise.all($$('img', area).map(i => i.decode().catch(() => {})));
      loading(false);
      toast(`A4 ${pages.length}ページを印刷します（倍率100%・余白なしで）`);
      document.body.classList.add('printing');
      const done = () => { document.body.classList.remove('printing'); area.innerHTML = ''; window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      window.print();
      setTimeout(() => { if (document.body.classList.contains('printing')) done(); }, 60000);
    }

    $('#lbDriveBtn').addEventListener('click', async () => {
      if (!state.current?.isOwner) return toast('Driveに保存できるのは作成者のみです', true);
      loading(true, 'ラベル画像をDriveへ保存しています…');
      try {
        if (!state.current.id && !(await saveCurrent(true))) return;
        await render();
        state.current.data.labelFiles = state.current.data.labelFiles || [];
        const stamp = today().replace(/\./g, '');
        const savedAt = new Date().toISOString();
        for (const [k, name] of [['disc', '盤面'], ['front', 'ジャケット表'], ['back', '裏ジャケット']]) {
          const blob = await canvasBlob(lastCanvas[k]);
          const base64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
          const r = await api('uploadFile', { projectId: state.current.id, kind: 'label', name: `ラベル_${name}_${baseName()}_${stamp}.png`, mimeType: 'image/png', base64 });
          state.current.data.labelFiles.push({ name: r.file.name, url: r.file.url, fileId: r.file.fileId, kind: k, savedAt });
        }
        await uploadOriginals();
        await saveSettings(true);
        allLoaded = false;
        if (scope === 'all') await loadAllLabels(); else renderSaved();
        renderThumbs();
        toast('ラベル画像3枚をGoogleドライブの「ラベル」フォルダに保存しました（下の一覧から選んで印刷できます）');
      } catch (err) { toast(err.message, true); }
      finally { loading(false); }
    });

    /* ---------- 今のデザインを印刷 ---------- */
    $('#lbPrintBtn').addEventListener('click', async () => {
      const pr = { disc: F('PrDisc').checked, front: F('PrFront').checked, back: F('PrBack').checked };
      if (!pr.disc && !pr.front && !pr.back) return toast('印刷するものを選んでください', true);
      loading(true, '印刷の準備をしています…');
      try {
        const o = await render();
        const list = [];
        if (pr.disc) { const src = lastCanvas.disc.toDataURL('image/png'); for (let i = 0; i < o.faces; i++) list.push({ src, kind: 'disc', w: o.outer, h: o.outer }); }
        if (pr.front) list.push({ src: lastCanvas.front.toDataURL('image/png'), kind: 'front', w: 120, h: 120 });
        if (pr.back) list.push({ src: lastCanvas.back.toDataURL('image/png'), kind: 'back', w: 151, h: 118 });
        saveSettings(true);
        await printItems(list, o);
      } catch (err) { loading(false); toast(err.message, true); }
    });

    return { open, render };
  })();

  /* ============================================================
   *  オープニング映像
   * ============================================================ */
  function renderOpening() {
    if (!CFG.OPENING_VIDEO_URL) return;
    $('#openingMedia').innerHTML = mediaEmbed(CFG.OPENING_VIDEO_URL, 'video');
    $('#openingBox').hidden = false;
  }

  /* ============================================================
   *  初期化
   * ============================================================ */
  function initSelectors() {
    const s = settings();
    $('#modelSelect').innerHTML = Object.entries(CFG.MODELS || {}).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    $('#thinkingSelect').innerHTML = Object.entries(CFG.THINKING_LEVELS || {}).map(([k, v]) => `<option value="${v.value}">${esc(v.label)}</option>`).join('');
    $('#modelSelect').value = s.model || 'auto';
    $('#thinkingSelect').value = s.thinking || 'medium';
    $('#modelSelect').addEventListener('change', e => saveSettings({ model: e.target.value }));
    $('#thinkingSelect').addEventListener('change', e => saveSettings({ thinking: e.target.value }));
    sForm.voice.innerHTML = (CFG.TTS_VOICES || ['Kore']).map(v => `<option>${esc(v)}</option>`).join('');
  }

  async function init() {
    const ver = CFG.APP_VERSION || 'v1.0.0';
    document.title = CFG.APP_NAME || document.title;
    $('#appTitle').textContent = CFG.APP_NAME || 'CDダビング工房';
    $('#appVersion').textContent = ver;
    $('#footerVersion').textContent = `${CFG.APP_NAME || 'CDダビング工房'} ${ver}${isMock() ? '（モック）' : ''}`;
    $('#authVersion').textContent = `${CFG.APP_NAME || 'CDダビング工房'}　バージョン ${ver}${isMock() ? '（モック）' : ''}`;
    $('#modeBadge').hidden = !isMock();
    setKeyStatus(getLocalKeys().some(Boolean) ? '🔑 キー設定済み（待機中）' : (isMock() ? '🔑 キー未設定' : '🔑 GAS側キーを使用'), '');
    initSelectors();
    renderGuides();
    renderChat();
    bindMicButtons();
    $('#micStopBtn').addEventListener('click', () => Voice.stop());
    renderOpening();

    if (state.token) {
      try {
        const r = await api('me');
        state.user = r.user;
        return afterLogin(r.mustChange);
      } catch { /* トークン失効 */ }
    }
    showView('authView');
    if (state.pendingOpenId) toast('共有されたCDを見るには、ログインしてください');
  }

  init();
})();

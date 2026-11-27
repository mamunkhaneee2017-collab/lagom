
/* =====================================================================
   LAGOM 職員向け 介護記録・服薬管理システム(デモ版・架空データ)
   ---------------------------------------------------------------------
   レイヤー構成(上から順に依存。UIはデータの保存先を知らない)
     1. CONFIG ............ データ取得元の切り替え('mock' | 'rest')
     2. ドメイン定数 ...... 服薬タイミング(Java側 enum と同名を想定)
     3. データ層
        3-1 SEED .......... 架空のダミーデータ(実在の人物とは無関係)
        3-2 storage ....... localStorage の安全なラッパー
        3-3 createMockApi . localStorage を DB 代わりにしたモック実装
        3-4 createRestApi . Spring Boot REST API 用の fetch 実装
     4. セッション ........ ログイン状態(クライアント側で保持)
     5. UI ................ 画面描画とイベント処理(api.* だけを呼ぶ)

   Spring Boot へ移行する場合は CONFIG.dataSource を 'rest' にし、
   apiBaseUrl を設定するだけで UI 側のコードは変更不要です。
   想定エンドポイント:
     POST   /api/auth/login                       {staffName, password} → {staffName, token}
     GET    /api/facilities                       → [{id, name, residentCount}]
     GET    /api/facilities/{id}/residents        → [Resident]
     GET    /api/residents/{id}                   → Resident
     GET    /api/medication-records?date=&facilityId=&residentId= → [MedicationRecord]
     POST   /api/medication-records               {residentId, prescriptionId, timing, date} → MedicationRecord
     DELETE /api/medication-records/{id}          → 204
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 1. CONFIG ---------- */
  var CONFIG = {
    dataSource: 'mock',            // 'mock' = localStorage / 'rest' = Spring Boot
    apiBaseUrl: '/api',            // 例: 'https://care.example.jp/api'
    storagePrefix: 'lagom-demo:'
  };

  /* ---------- 2. ドメイン定数 ---------- */
  var TIMINGS = [
    { key: 'MORNING', label: '朝' },
    { key: 'NOON',    label: '昼' },
    { key: 'EVENING', label: '夕' },
    { key: 'BEDTIME', label: '就寝前' }
  ];
  var TIMING_LABEL = {};
  TIMINGS.forEach(function (t) { TIMING_LABEL[t.key] = t.label; });

  /* ---------- 3-1. SEED(架空データ) ----------
     拠点名は実在の施設名、入居者・服薬内容はすべて架空です。 */
  var MEDS = {
    amlo:  ['アムロジピン錠 5mg', '1錠'],
    mag:   ['酸化マグネシウム錠 330mg', '1錠'],
    lanso: ['ランソプラゾールOD錠 15mg', '1錠'],
    metf:  ['メトホルミン塩酸塩錠 250mg', '1錠'],
    done:  ['ドネペジル塩酸塩錠 5mg', '1錠'],
    zolp:  ['ゾルピデム酒石酸塩錠 5mg', '1錠'],
    furo:  ['フロセミド錠 20mg', '1錠'],
    aspi:  ['アスピリン腸溶錠 100mg', '1錠'],
    vitd:  ['エルデカルシトールカプセル 0.75μg', '1カプセル'],
    cand:  ['カンデサルタン錠 4mg', '1錠'],
    seno:  ['センノシド錠 12mg', '2錠'],
    rebam: ['レバミピド錠 100mg', '1錠'],
    meman: ['メマンチン塩酸塩錠 10mg', '1錠']
  };
  var TIMING_CODE = { M: 'MORNING', N: 'NOON', E: 'EVENING', B: 'BEDTIME' };

  var FACILITIES = [
    { id: 1, name: 'シモン八ケ崎' },
    { id: 2, name: 'いろは常盤平' },
    { id: 3, name: 'ディアマンテ小金原' },
    { id: 4, name: 'ジャルダン流山' },
    { id: 5, name: 'ジャルダン柏たなか' },
    { id: 6, name: 'ソールオリエンス旭' }
  ];

  // [id, 拠点id, 氏名, ふりがな, 年齢, 要介護度, 居室, 入居日, 状態('stable'|'watch'), 状態メモ, 処方[[薬, 'MNEB']]]
  var RESIDENT_ROWS = [
    [101, 1, '山田 花子', 'やまだ はなこ', 86, '要介護2', '201', '2021-08-02', 'stable', '食事・水分摂取量ともに良好。日中はリビングで過ごすことが多い。', [['amlo', 'M'], ['mag', 'ME'], ['lanso', 'M']]],
    [102, 1, '佐藤 一郎', 'さとう いちろう', 82, '要介護3', '203', '2022-01-15', 'watch', '微熱(37.2℃前後)が続いているため、水分摂取を促し検温を1日3回実施中。', [['furo', 'M'], ['aspi', 'M'], ['rebam', 'MNE'], ['zolp', 'B']]],
    [103, 1, '鈴木 トメ', 'すずき とめ', 91, '要介護4', '105', '2021-07-20', 'stable', '車いす移乗は2名介助。夜間の睡眠は安定している。', [['done', 'M'], ['mag', 'ME'], ['seno', 'B']]],
    [104, 1, '高橋 正男', 'たかはし まさお', 78, '要介護1', '208', '2024-04-10', 'stable', '歩行器で自立歩行。午後のリハビリ体操に毎日参加。', [['metf', 'ME'], ['cand', 'M']]],

    [201, 2, '田中 静子', 'たなか しずこ', 88, '要介護2', '102', '2021-05-06', 'stable', '季節の行事への参加意欲が高く、表情も明るい。', [['amlo', 'M'], ['vitd', 'M'], ['mag', 'E']]],
    [202, 2, '伊藤 清', 'いとう きよし', 84, '要介護3', '104', '2022-09-01', 'watch', '食事摂取量が7割程度に低下。体重を週1回測定し経過観察中。', [['lanso', 'M'], ['rebam', 'MNE'], ['meman', 'E']]],
    [203, 2, '渡辺 ふみ', 'わたなべ ふみ', 93, '要介護4', '201', '2021-04-18', 'stable', '日中は傾眠傾向があるが、バイタルは安定。', [['done', 'M'], ['furo', 'M'], ['seno', 'B']]],
    [204, 2, '中村 次郎', 'なかむら じろう', 80, '要介護2', '203', '2023-06-12', 'stable', '囲碁クラブを楽しみにしており、他の入居者との交流も良好。', [['cand', 'M'], ['aspi', 'M'], ['zolp', 'B']]],
    [205, 2, '小林 和子', 'こばやし かずこ', 76, '要介護1', '205', '2025-02-03', 'stable', '入居後の生活リズムが定着。身の回りのことはほぼ自立。', [['metf', 'ME']]],

    [301, 3, '加藤 茂', 'かとう しげる', 87, '要介護3', '101', '2020-03-25', 'watch', '夜間の離床が増加。転倒予防のため離床センサーを使用中。', [['meman', 'E'], ['mag', 'ME'], ['zolp', 'B']]],
    [302, 3, '吉田 久子', 'よしだ ひさこ', 90, '要介護2', '106', '2020-05-11', 'stable', 'ご家族の面会が週2回あり、穏やかに過ごされている。', [['amlo', 'M'], ['vitd', 'M']]],
    [303, 3, '山本 勝', 'やまもと まさる', 83, '要介護2', '202', '2022-11-07', 'stable', '食事療法を継続中。血糖値は安定している。', [['metf', 'MNE'], ['aspi', 'M']]],

    [401, 4, '松本 千代', 'まつもと ちよ', 89, '要介護3', '102', '2023-09-04', 'stable', '朝の散歩(介助付き)を日課にしている。', [['amlo', 'M'], ['done', 'M'], ['mag', 'E']]],
    [402, 4, '井上 勇', 'いのうえ いさむ', 81, '要介護2', '105', '2023-10-16', 'watch', '右膝の痛みの訴えあり。訪問看護と連携し経過観察中。', [['lanso', 'M'], ['rebam', 'MNE']]],
    [403, 4, '木村 節子', 'きむら せつこ', 85, '要介護2', '201', '2024-01-22', 'stable', '手芸レクリエーションに積極的に参加。', [['cand', 'M'], ['vitd', 'M'], ['seno', 'B']]],
    [404, 4, '林 博', 'はやし ひろし', 79, '要介護1', '204', '2024-07-01', 'stable', '自室で読書をして過ごすことが多い。', [['metf', 'ME'], ['zolp', 'B']]],

    [501, 5, '斎藤 よし子', 'さいとう よしこ', 92, '要介護4', '101', '2024-03-11', 'watch', '嚥下機能の低下がみられるため、とろみ食で対応中。', [['done', 'M'], ['furo', 'M'], ['mag', 'ME']]],
    [502, 5, '清水 実', 'しみず みのる', 80, '要介護2', '103', '2024-05-20', 'stable', 'リハビリに意欲的。歩行距離が少しずつ伸びている。', [['amlo', 'M'], ['aspi', 'M']]],
    [503, 5, '山口 冨美子', 'やまぐち ふみこ', 86, '要介護3', '202', '2024-08-05', 'stable', '夜間の睡眠は安定。日中は談話室で過ごす。', [['meman', 'E'], ['lanso', 'M'], ['seno', 'B']]],

    [601, 6, '森 敏夫', 'もり としお', 84, '要介護2', '102', '2025-01-14', 'stable', '入居3か月を経て生活に慣れてきた。食欲良好。', [['cand', 'M'], ['metf', 'ME']]],
    [602, 6, '池田 ハル', 'いけだ はる', 95, '要介護4', '103', '2025-03-03', 'watch', '血圧がやや高めで推移。朝夕の測定を継続中。', [['amlo', 'M'], ['furo', 'M'], ['rebam', 'MNE'], ['zolp', 'B']]],
    [603, 6, '橋本 弘子', 'はしもと ひろこ', 77, '要介護1', '201', '2025-06-23', 'stable', '園芸活動を楽しまれている。', [['vitd', 'M'], ['mag', 'E']]],
    [604, 6, '石川 進', 'いしかわ すすむ', 88, '要介護3', '204', '2025-09-08', 'stable', '車いすでの移動。会話がはずみ、表情が穏やか。', [['done', 'M'], ['aspi', 'M'], ['seno', 'B']]]
  ];

  var RESIDENTS = RESIDENT_ROWS.map(function (r) {
    return {
      id: r[0], facilityId: r[1], name: r[2], kana: r[3], age: r[4], careLevel: r[5],
      room: r[6], moveInDate: r[7],
      status: { level: r[8], note: r[9] },
      prescriptions: r[10].map(function (rx, i) {
        return {
          id: r[0] + '-' + (i + 1),
          medicationName: MEDS[rx[0]][0],
          dose: MEDS[rx[0]][1],
          timings: rx[1].split('').map(function (c) { return TIMING_CODE[c]; })
        };
      })
    };
  });

  /* ---------- 3-2. storage ---------- */
  var storage = {
    get: function (key, fallback) {
      try {
        var raw = window.localStorage.getItem(CONFIG.storagePrefix + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) { return fallback; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(CONFIG.storagePrefix + key, JSON.stringify(value)); return true; }
      catch (e) { return false; }
    },
    remove: function (key) {
      try { window.localStorage.removeItem(CONFIG.storagePrefix + key); } catch (e) { /* noop */ }
    }
  };

  function ApiError(status, message) {
    this.name = 'ApiError'; this.status = status; this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  /* ---------- 3-3. モックAPI(localStorage) ----------
     すべて Promise を返し、REST 実装と同じ形のデータを返す。 */
  function createMockApi() {
    var RECORDS_KEY = 'medicationRecords';
    var memoryRecords = null;  // localStorage が使えない環境用のフォールバック

    function respond(value) {
      return new Promise(function (resolve) { setTimeout(function () { resolve(clone(value)); }, 60); });
    }
    function fail(status, msg) { return Promise.reject(new ApiError(status, msg)); }
    function readRecords() { return memoryRecords || storage.get(RECORDS_KEY, []); }
    function writeRecords(list) { if (!storage.set(RECORDS_KEY, list)) memoryRecords = list; }
    function newId() {
      return 'rec-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }

    return {
      sourceLabel: 'モックAPI(ブラウザの localStorage に保存)',

      login: function (cred) {
        var name = (cred.staffName || '').trim();
        if (!name) return fail(400, '職員名を入力してください');
        return respond({ staffName: name, token: 'demo-token' });
      },

      listFacilities: function () {
        return respond(FACILITIES.map(function (f) {
          return {
            id: f.id, name: f.name,
            residentCount: RESIDENTS.filter(function (r) { return r.facilityId === f.id; }).length
          };
        }));
      },

      listResidents: function (facilityId) {
        return respond(RESIDENTS.filter(function (r) { return r.facilityId === Number(facilityId); }));
      },

      getResident: function (residentId) {
        var r = RESIDENTS.find(function (x) { return x.id === Number(residentId); });
        return r ? respond(r) : fail(404, '利用者が見つかりません');
      },

      listMedicationRecords: function (query) {
        var q = query || {};
        var ids = null;
        if (q.facilityId != null) {
          ids = RESIDENTS.filter(function (r) { return r.facilityId === Number(q.facilityId); })
                         .map(function (r) { return r.id; });
        }
        return respond(readRecords().filter(function (rec) {
          return (!q.date || rec.date === q.date) &&
                 (q.residentId == null || rec.residentId === Number(q.residentId)) &&
                 (!ids || ids.indexOf(rec.residentId) !== -1);
        }));
      },

      // 本番ではサーバーが記録者(認証ユーザー)と時刻を確定させる想定。
      createMedicationRecord: function (input, session) {
        var list = readRecords();
        var dup = list.find(function (rec) {
          return rec.date === input.date && rec.residentId === input.residentId &&
                 rec.prescriptionId === input.prescriptionId && rec.timing === input.timing;
        });
        if (dup) return respond(dup); // 二重登録防止(冪等)
        var rec = {
          id: newId(),
          residentId: input.residentId,
          prescriptionId: input.prescriptionId,
          timing: input.timing,
          date: input.date,
          staffName: session.staffName,
          recordedAt: new Date().toISOString()
        };
        list.push(rec);
        writeRecords(list);
        return respond(rec);
      },

      deleteMedicationRecord: function (id) {
        writeRecords(readRecords().filter(function (rec) { return rec.id !== id; }));
        return respond(null);
      },

      resetDemoData: function () {
        memoryRecords = null;
        storage.remove(RECORDS_KEY);
        return respond(null);
      }
    };
  }

  /* ---------- 3-4. REST API(Spring Boot 用) ---------- */
  function createRestApi(baseUrl) {
    function request(method, path, body, session) {
      var headers = { 'Accept': 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (session && session.token) headers['Authorization'] = 'Bearer ' + session.token;
      return fetch(baseUrl + path, {
        method: method, headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      }).then(function (res) {
        if (!res.ok) throw new ApiError(res.status, 'サーバーエラー(' + res.status + ')');
        return res.status === 204 ? null : res.json();
      });
    }
    function qs(obj) {
      var p = new URLSearchParams();
      Object.keys(obj || {}).forEach(function (k) { if (obj[k] != null && obj[k] !== '') p.append(k, obj[k]); });
      var s = p.toString();
      return s ? '?' + s : '';
    }
    var enc = encodeURIComponent;
    var s = function () { return Session.get(); };

    return {
      sourceLabel: 'REST API(' + baseUrl + ')',
      login: function (cred) { return request('POST', '/auth/login', cred); },
      listFacilities: function () { return request('GET', '/facilities', undefined, s()); },
      listResidents: function (fid) { return request('GET', '/facilities/' + enc(fid) + '/residents', undefined, s()); },
      getResident: function (rid) { return request('GET', '/residents/' + enc(rid), undefined, s()); },
      listMedicationRecords: function (q) { return request('GET', '/medication-records' + qs(q), undefined, s()); },
      // 記録者はサーバー側でトークンから決定するため、body には含めない
      createMedicationRecord: function (input, session) { return request('POST', '/medication-records', input, session); },
      deleteMedicationRecord: function (id) { return request('DELETE', '/medication-records/' + enc(id), undefined, s()); },
      resetDemoData: function () { return Promise.reject(new ApiError(405, 'REST接続時はリセットできません')); }
    };
  }

  /* ---------- 4. セッション ---------- */
  var Session = {
    get: function () { return storage.get('session', null); },
    set: function (s) { storage.set('session', s); },
    clear: function () { storage.remove('session'); }
  };

  var api = CONFIG.dataSource === 'rest' ? createRestApi(CONFIG.apiBaseUrl) : createMockApi();

  /* =====================================================================
     5. UI
     ===================================================================== */
  var app = document.getElementById('staff-app');
  if (!app) return;
  var root = document.getElementById('sa-root');
  var live = document.getElementById('sa-live');
  var userEl = document.getElementById('sa-user');
  var logoutBtn = document.getElementById('sa-logout');
  var closeBtn = document.getElementById('sa-close');
  var headerBtn = document.querySelector('.btn-staff');
  var siteRegions = Array.prototype.slice.call(document.querySelectorAll(
    'body > header, body > main, body > footer, body > .skip-link, body > .sticky-cta, body > .back-to-top'));

  var state = {
    view: 'login',
    facilityId: storage.get('lastFacility', 1),
    residentId: null
  };
  var lastOpener = null;
  var pushedHash = false;
  var busy = false;

  /* ---- helpers ---- */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function fmtDateLong(iso) {
    var p = iso.split('-');
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  }
  function fmtTime(iso) {
    return new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  }
  function stayLength(iso) {
    var p = iso.split('-');
    var now = new Date();
    var months = (now.getFullYear() - p[0]) * 12 + (now.getMonth() + 1 - p[1]);
    if (now.getDate() < +p[2]) months--;
    if (months < 1) return '入居1か月未満';
    var y = Math.floor(months / 12), m = months % 12;
    return '入居' + (y ? y + '年' : '') + (m ? m + 'か月' : '');
  }
  function statusTag(level) {
    return level === 'watch'
      ? '<span class="tag tag-watch">要観察</span>'
      : '<span class="tag tag-stable">安定</span>';
  }
  function doseTotal(resident) {
    return resident.prescriptions.reduce(function (n, rx) { return n + rx.timings.length; }, 0);
  }
  function avatar(resident, large) {
    // 写真未登録時のプレースホルダー(姓の1文字目+シルエット)
    return '<span class="avatar' + (large ? ' lg' : '') + '"' +
      (large ? ' role="img" aria-label="' + esc(resident.name) + ' 様の写真(未登録)"' : ' aria-hidden="true"') + '>' +
      '<svg viewBox="0 0 40 30" fill="currentColor" aria-hidden="true"><circle cx="20" cy="9" r="7"/><path d="M4 30c0-9 7-14 16-14s16 5 16 14z"/></svg>' +
      '<span>' + esc(resident.name.charAt(0)) + '</span></span>';
  }
  function announce(msg) {
    live.textContent = '';
    setTimeout(function () { live.textContent = msg; }, 30);
  }
  function focusHeading() {
    var h = root.querySelector('[data-view-heading]');
    if (h) h.focus({ preventScroll: true });
    app.scrollTop = 0;
  }
  function showError(err) {
    root.innerHTML = '<div class="sa-empty" role="alert">データを読み込めませんでした。' +
      esc(err && err.message ? err.message : '') + '<br><button type="button" class="linkbtn" data-action="retry">再読み込み</button></div>';
  }
  function updateBar() {
    var s = Session.get();
    if (s) {
      userEl.innerHTML = 'ログイン中:<b>' + esc(s.staffName) + '</b>';
      userEl.hidden = false; logoutBtn.hidden = false;
    } else {
      userEl.hidden = true; logoutBtn.hidden = true;
    }
  }

  /* ---- views ---- */
  function renderLogin() {
    root.innerHTML =
      '<div class="login-card">' +
        '<span class="demo-badge">デモ版・架空データ</span>' +
        '<h2 class="sa-h" tabindex="-1" data-view-heading>職員ログイン</h2>' +
        '<p class="sa-sub">デモ版のため認証は行いません。入力した職員名が、服薬記録の「記録者」として保存されます。</p>' +
        '<form id="sa-login" novalidate>' +
          '<div class="field">' +
            '<label for="sa-name">職員名 <span aria-hidden="true">(必須)</span></label>' +
            '<input id="sa-name" name="staffName" type="text" autocomplete="off" maxlength="30" required aria-required="true" aria-describedby="sa-name-hint" placeholder="例:介護 太郎">' +
            '<span class="hint" id="sa-name-hint">架空の名前で入力してください。</span>' +
          '</div>' +
          '<div class="field">' +
            '<label for="sa-pass">パスワード</label>' +
            '<input id="sa-pass" name="password" type="password" autocomplete="off" aria-describedby="sa-pass-hint">' +
            '<span class="hint" id="sa-pass-hint">デモ版のため、空欄でもログインできます。</span>' +
          '</div>' +
          '<div class="login-actions">' +
            '<button type="submit" class="btn btn-primary">ログイン</button>' +
            '<button type="button" class="linkbtn" data-action="demo-login">デモ職員(介護 太郎)としてログイン</button>' +
          '</div>' +
        '</form>' +
      '</div>';
  }

  function renderFacilities(focusSelector) {
    var date = todayKey();
    return Promise.all([
      api.listFacilities(),
      api.listResidents(state.facilityId),
      api.listMedicationRecords({ date: date, facilityId: state.facilityId })
    ]).then(function (res) {
      var facilities = res[0], residents = res[1], records = res[2];
      if (!facilities.some(function (f) { return f.id === state.facilityId; })) {
        state.facilityId = facilities[0].id;
        return renderFacilities(focusSelector);
      }
      var current = facilities.find(function (f) { return f.id === state.facilityId; });
      var doneBy = {};
      records.forEach(function (r) { doneBy[r.residentId] = (doneBy[r.residentId] || 0) + 1; });
      var totalAll = 0, doneAll = 0;

      var cards = residents.map(function (r) {
        var total = doseTotal(r), done = doneBy[r.id] || 0;
        totalAll += total; doneAll += done;
        return '<li><button type="button" class="res-card" data-action="open-resident" data-id="' + r.id + '">' +
          avatar(r, false) +
          '<span class="meta">' +
            '<span class="kn">' + esc(r.kana) + '</span>' +
            '<span class="nm" style="display:block">' + esc(r.name) + ' 様</span>' +
            '<span class="row">' + statusTag(r.status.level) +
              '<span class="tag tag-room">' + esc(r.room) + '号室</span></span>' +
            '<span class="row"><span class="progress' + (done >= total ? ' done' : '') + '">本日の投薬 ' + done + '/' + total +
              (done >= total ? ' 完了' : '') + '</span></span>' +
          '</span></button></li>';
      }).join('');

      root.innerHTML =
        '<div class="sa-headrow">' +
          '<div><p class="eyebrow">拠点別一覧</p><h2 class="sa-h" tabindex="-1" data-view-heading>入居者一覧</h2></div>' +
          '<p class="sa-date"><time datetime="' + date + '">' + esc(fmtDateLong(date)) + '</time></p>' +
        '</div>' +
        '<div class="fac-grid" role="group" aria-label="拠点を選択">' +
          facilities.map(function (f) {
            return '<button type="button" class="fac-btn" data-action="select-facility" data-id="' + f.id + '" aria-pressed="' + (f.id === state.facilityId) + '">' +
              '<span class="fn">' + esc(f.name) + '</span>' +
              '<span class="fc">入居者 <b>' + f.residentCount + '</b> 名</span></button>';
          }).join('') +
        '</div>' +
        '<div class="sa-headrow">' +
          '<h3 id="sa-res-h" style="font-size:1.1rem;">' + esc(current.name) + ' の入居者(' + residents.length + '名)</h3>' +
          '<p class="progress' + (totalAll && doneAll >= totalAll ? ' done' : '') + '">拠点全体の本日の投薬:' + doneAll + '/' + totalAll + '</p>' +
        '</div>' +
        (residents.length
          ? '<ul class="res-grid" aria-labelledby="sa-res-h">' + cards + '</ul>'
          : '<p class="sa-empty">この拠点の入居者データはありません。</p>') +
        footer();

      if (focusSelector) {
        var el = root.querySelector(focusSelector);
        if (el) el.focus();
      } else {
        focusHeading();
      }
    });
  }

  function renderResident(opts) {
    opts = opts || {};
    var date = todayKey();
    return Promise.all([
      api.getResident(state.residentId),
      api.listMedicationRecords({ date: date, residentId: state.residentId }),
      api.listFacilities()
    ]).then(function (res) {
      var r = res[0], records = res[1];
      var facility = res[2].find(function (f) { return f.id === r.facilityId; }) || { name: '' };
      var recBy = {};
      records.forEach(function (rec) { recBy[rec.prescriptionId + '|' + rec.timing] = rec; });
      var total = doseTotal(r), done = 0;

      var slots = TIMINGS.map(function (t) {
        var rows = r.prescriptions.filter(function (rx) { return rx.timings.indexOf(t.key) !== -1; });
        if (!rows.length) return '';
        return '<div class="slot" role="group" aria-labelledby="slot-' + t.key + '">' +
          '<h4 id="slot-' + t.key + '">' + t.label + '</h4>' +
          rows.map(function (rx) {
            var key = rx.id + '|' + t.key;
            var rec = recBy[key];
            var what = t.label + ' ' + rx.medicationName;
            var action;
            if (rec) {
              done++;
              action =
                '<div class="given">' +
                  '<span class="ok">✓ 投薬済み</span>' +
                  '<span>記録者:<b>' + esc(rec.staffName) + '</b> ・ 時刻:<time datetime="' + esc(rec.recordedAt) + '">' + esc(fmtTime(rec.recordedAt)) + '</time></span>' +
                '</div>' +
                '<button type="button" class="btn-undo" data-action="undo" data-record-id="' + esc(rec.id) + '" data-key="' + esc(key) +
                  '" aria-label="' + esc(what) + ' の投薬記録を取り消す">取消</button>';
            } else {
              action =
                '<button type="button" class="btn-give" data-action="give" data-prescription-id="' + esc(rx.id) + '" data-timing="' + t.key +
                  '" data-key="' + esc(key) + '" aria-label="' + esc(what) + ' を投薬済みとして記録">投薬済み</button>';
            }
            return '<div class="dose">' +
              '<div><div class="dn">' + esc(rx.medicationName) + '</div><div class="dd">' + esc(rx.dose) + ' / ' + t.label + '</div></div>' +
              '<div class="act">' + action + '</div></div>';
          }).join('') +
        '</div>';
      }).join('');

      root.innerHTML =
        '<button type="button" class="backbtn" data-action="back">← ' + esc(facility.name) + ' の一覧へ戻る</button>' +
        '<div class="profile-grid">' +
          '<section class="panel" aria-labelledby="sa-prof-name">' +
            '<p class="eyebrow">利用者プロフィール</p>' +
            '<div class="prof-head">' + avatar(r, true) +
              '<div><div class="kn">' + esc(r.kana) + '</div>' +
              '<h2 class="nm" id="sa-prof-name" tabindex="-1" data-view-heading>' + esc(r.name) + ' 様</h2>' +
              '<span class="tag tag-room">' + esc(r.room) + '号室</span></div>' +
            '</div>' +
            '<dl class="facts">' +
              '<dt>拠点</dt><dd>' + esc(facility.name) + '</dd>' +
              '<dt>入居日</dt><dd><time datetime="' + esc(r.moveInDate) + '">' + esc(fmtDateLong(r.moveInDate)) + '</time><br><span class="status-note">' + esc(stayLength(r.moveInDate)) + '</span></dd>' +
              '<dt>年齢</dt><dd>' + esc(r.age) + '歳</dd>' +
              '<dt>要介護度</dt><dd>' + esc(r.careLevel) + '</dd>' +
              '<dt>現在の状態</dt><dd>' + statusTag(r.status.level) + '<p class="status-note">' + esc(r.status.note) + '</p></dd>' +
            '</dl>' +
          '</section>' +
          '<section class="panel" aria-labelledby="sa-med-h">' +
            '<div class="med-head"><h3 id="sa-med-h">本日の服薬スケジュール</h3>' +
              '<span class="progress' + (done >= total ? ' done' : '') + '" id="sa-med-progress">' + done + '/' + total + ' 投薬済み</span></div>' +
            '<p class="sa-sub"><time datetime="' + date + '">' + esc(fmtDateLong(date)) + '</time> ・ 「投薬済み」を押すと記録者と時刻が保存されます。</p>' +
            slots +
            '<p class="med-note">※薬剤名・用量はUI確認用のサンプルです。実在の処方・医療的判断とは関係ありません。</p>' +
          '</section>' +
        '</div>' +
        footer();

      if (opts.focusKey) {
        var target = root.querySelector('[data-key="' + opts.focusKey + '"]');
        if (target) target.focus(); else focusHeading();
      } else {
        focusHeading();
      }
      return { resident: r, done: done, total: total };
    });
  }

  function footer() {
    return '<div class="sa-foot"><span>データ取得元:' + esc(api.sourceLabel) + '</span>' +
      (CONFIG.dataSource === 'mock'
        ? '<button type="button" class="linkbtn" data-action="reset">デモ記録をすべてリセット</button>'
        : '') + '</div>';
  }

  function render(opts) {
    updateBar();
    if (!Session.get()) { state.view = 'login'; }
    var p;
    if (state.view === 'login') { renderLogin(); focusHeading(); p = Promise.resolve(); }
    else if (state.view === 'resident') { p = renderResident(opts); }
    else { p = renderFacilities(opts && opts.focusSelector); }
    return p.catch(showError);
  }

  /* ---- actions ---- */
  function login(name, password) {
    return api.login({ staffName: name, password: password || '' }).then(function (s) {
      Session.set(s);
      state.view = 'facilities';
      announce(s.staffName + ' としてログインしました');
      return render();
    });
  }

  function handleLoginSubmit(form) {
    var input = form.querySelector('#sa-name');
    var name = input.value.trim();
    var old = form.querySelector('#sa-name-err');
    if (old) old.remove();
    if (!name) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'sa-name-err sa-name-hint');
      input.insertAdjacentHTML('afterend', '<span class="err" id="sa-name-err">職員名を入力してください。</span>');
      input.focus();
      return;
    }
    login(name, form.querySelector('#sa-pass').value).catch(showError);
  }

  root.addEventListener('submit', function (e) {
    if (e.target.id === 'sa-login') { e.preventDefault(); handleLoginSubmit(e.target); }
  });

  root.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-action]');
    if (!btn || busy) return;
    var action = btn.getAttribute('data-action');

    if (action === 'demo-login') { login('介護 太郎').catch(showError); }

    else if (action === 'select-facility') {
      state.facilityId = Number(btn.getAttribute('data-id'));
      storage.set('lastFacility', state.facilityId);
      render({ focusSelector: '.fac-btn[data-id="' + state.facilityId + '"]' }).then(function () {
        var h = root.querySelector('#sa-res-h');
        if (h) announce(h.textContent + 'を表示しています');
      });
    }

    else if (action === 'open-resident') {
      state.residentId = Number(btn.getAttribute('data-id'));
      state.view = 'resident';
      render();
    }

    else if (action === 'back') {
      var rid = state.residentId;
      state.view = 'facilities';
      render({ focusSelector: '.res-card[data-id="' + rid + '"]' });
    }

    else if (action === 'give') {
      var session = Session.get();
      var key = btn.getAttribute('data-key');
      busy = true; btn.disabled = true; btn.textContent = '記録中…';
      api.createMedicationRecord({
        residentId: state.residentId,
        prescriptionId: btn.getAttribute('data-prescription-id'),
        timing: btn.getAttribute('data-timing'),
        date: todayKey()
      }, session).then(function (rec) {
        return renderResident({ focusKey: key }).then(function (info) {
          announce(TIMING_LABEL[rec.timing] + 'の薬を投薬済みとして記録しました。記録者 ' + rec.staffName +
            '、時刻 ' + fmtTime(rec.recordedAt) + '。本日 ' + info.done + '/' + info.total + ' 完了。');
        });
      }).catch(showError).then(function () { busy = false; });
    }

    else if (action === 'undo') {
      if (!window.confirm('この投薬記録を取り消しますか?')) return;
      var k = btn.getAttribute('data-key');
      busy = true;
      api.deleteMedicationRecord(btn.getAttribute('data-record-id'))
        .then(function () { return renderResident({ focusKey: k }); })
        .then(function () { announce('投薬記録を取り消しました'); })
        .catch(showError).then(function () { busy = false; });
    }

    else if (action === 'reset') {
      if (!window.confirm('このブラウザに保存されたデモの投薬記録をすべて削除しますか?')) return;
      api.resetDemoData().then(function () { announce('デモ記録をリセットしました'); return render(); }).catch(showError);
    }

    else if (action === 'retry') { render(); }
  });

  logoutBtn.addEventListener('click', function () {
    Session.clear();
    state.view = 'login';
    state.residentId = null;
    announce('ログアウトしました');
    render();
  });

  /* ---- open / close(#staff で直接開くことも可能) ---- */
  function openApp() {
    if (app.classList.contains('is-open')) return;
    // モバイルメニューが開いていれば閉じる
    var mobileNav = document.querySelector('.mobile-nav');
    var menuToggle = document.querySelector('.menu-toggle');
    if (mobileNav) mobileNav.classList.remove('is-open');
    if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
    app.classList.add('is-open');
    document.body.classList.add('staff-open');
    siteRegions.forEach(function (el) { el.inert = true; el.setAttribute('aria-hidden', 'true'); });
    if (Session.get() && state.view === 'login') state.view = 'facilities';
    render();
  }

  function closeApp() {
    if (!app.classList.contains('is-open')) return;
    app.classList.remove('is-open');
    document.body.classList.remove('staff-open');
    siteRegions.forEach(function (el) { el.inert = false; el.removeAttribute('aria-hidden'); });
    var target = lastOpener && lastOpener.offsetParent !== null ? lastOpener : headerBtn;
    if (target) target.focus();
  }

  function requestClose() {
    if (pushedHash) { pushedHash = false; history.back(); }
    else {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* noop */ }
      closeApp();
    }
  }

  document.addEventListener('click', function (e) {
    var opener = e.target.closest('[data-open-staff]');
    if (!opener) return;
    e.preventDefault();
    lastOpener = opener;
    if (location.hash === '#staff') { openApp(); }
    else { pushedHash = true; location.hash = 'staff'; }
  });

  window.addEventListener('hashchange', function () {
    if (location.hash === '#staff') openApp();
    else { pushedHash = false; closeApp(); }
  });

  closeBtn.addEventListener('click', requestClose);
  app.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.preventDefault(); requestClose(); }
  });

  if (location.hash === '#staff') openApp();
})();

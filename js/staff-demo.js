
/* =====================================================================
   LAGOM 職員向け 介護記録・服薬管理システム(デモ版・架空データ)
   ---------------------------------------------------------------------
   レイヤー構成(上から順に依存。UIはデータの保存先を知らない)
     1. CONFIG ............ データ取得元の切り替え('mock' | 'rest')
     2. ドメイン定数 ...... 服薬タイミング・状態レベル・コメント分類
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
     GET    /api/facilities                       → [{id, name, residentCount, alertCount}]
     GET    /api/facilities/{id}/residents        → [Resident]
     GET    /api/residents/{id}                   → Resident
     PUT    /api/residents/{id}/condition         {level, note} → Condition
     POST   /api/residents/{id}/prescriptions     {medicationName, dose, timings, times, note} → Prescription
     PUT    /api/residents/{id}/prescriptions/{rxId}  同上 → Prescription
     DELETE /api/residents/{id}/prescriptions/{rxId}  → 204(処方の中止)
     GET    /api/residents/{id}/comments          → [Comment](新しい順)
     POST   /api/residents/{id}/comments          {category, text} → Comment
     DELETE /api/comments/{id}                    → 204
     GET    /api/medication-records?date=&from=&to=&facilityId=&residentId= → [MedicationRecord]
            (MedicationRecord には投薬時点の medicationName・dose・scheduledTime も保存する)
   出力(印刷・Excel・Word・テキスト)は js/staff-export.js がブラウザ内で作成するため、追加のAPIは不要。
   バックアップ・復元はモック時のみ(REST 接続時はサーバー側のDBバックアップで対応)。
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
  // 服薬タイミング(Java側 enum と同名を想定)と既定の服用時刻
  var TIMINGS = [
    { key: 'MORNING', label: '朝',     time: '08:00' },
    { key: 'NOON',    label: '昼',     time: '12:00' },
    { key: 'EVENING', label: '夕',     time: '18:00' },
    { key: 'BEDTIME', label: '就寝前', time: '21:00' }
  ];
  var TIMING_LABEL = {}, DEFAULT_TIME = {};
  TIMINGS.forEach(function (t) { TIMING_LABEL[t.key] = t.label; DEFAULT_TIME[t.key] = t.time; });

  // 状態レベル(1=安定 … 5=要緊急対応)。色だけに頼らず、必ず番号と名称を併記する。
  var LEVELS = [
    { lv: 1, label: '安定',       desc: '普段どおり。特記事項なし' },
    { lv: 2, label: '概ね安定',   desc: '軽い変化あり。通常のケアで様子を見る' },
    { lv: 3, label: '要観察',     desc: '変化あり。観察・記録の頻度を上げる' },
    { lv: 4, label: '注意',       desc: '看護師・ご家族へ連絡し、対応を検討する' },
    { lv: 5, label: '要緊急対応', desc: '医師への連絡・受診・救急要請を検討する' }
  ];
  function levelInfo(lv) { return LEVELS[Math.min(5, Math.max(1, Number(lv) || 1)) - 1]; }

  // 申し送り・コメントの分類(CONDITION は状態更新時にシステムが自動で作成)
  var COMMENT_CATEGORIES = [
    { key: 'GENERAL',    label: '一般' },
    { key: 'MEDICATION', label: '服薬' },
    { key: 'HEALTH',     label: '体調' },
    { key: 'MEAL',       label: '食事' },
    { key: 'FAMILY',     label: '家族連絡' }
  ];
  var CATEGORY_LABEL = { CONDITION: '状態変更' };
  COMMENT_CATEGORIES.forEach(function (c) { CATEGORY_LABEL[c.key] = c.label; });

  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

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
  var MED_NOTE = { metf: '食後', rebam: '食後', lanso: '朝食前', zolp: '就寝直前' };
  var TIMING_CODE = { M: 'MORNING', N: 'NOON', E: 'EVENING', B: 'BEDTIME' };

  var FACILITIES = [
    { id: 1, name: 'シモン八ケ崎' },
    { id: 2, name: 'いろは常盤平' },
    { id: 3, name: 'ディアマンテ小金原' },
    { id: 4, name: 'ジャルダン流山' },
    { id: 5, name: 'ジャルダン柏たなか' },
    { id: 6, name: 'ソールオリエンス旭' }
  ];

  // [id, 拠点id, 氏名, ふりがな, 年齢, 要介護度, 居室, 入居日, 状態レベル(1-5), 状態メモ, 処方[[薬, 'MNEB']]]
  var RESIDENT_ROWS = [
    [101, 1, '山田 花子', 'やまだ はなこ', 86, '要介護2', '201', '2021-08-02', 1, '食事・水分摂取量ともに良好。日中はリビングで過ごすことが多い。', [['amlo', 'M'], ['mag', 'ME'], ['lanso', 'M']]],
    [102, 1, '佐藤 一郎', 'さとう いちろう', 82, '要介護3', '203', '2022-01-15', 3, '微熱(37.2℃前後)が続いているため、水分摂取を促し検温を1日3回実施中。', [['furo', 'M'], ['aspi', 'M'], ['rebam', 'MNE'], ['zolp', 'B']]],
    [103, 1, '鈴木 トメ', 'すずき とめ', 91, '要介護4', '105', '2021-07-20', 1, '車いす移乗は2名介助。夜間の睡眠は安定している。', [['done', 'M'], ['mag', 'ME'], ['seno', 'B']]],
    [104, 1, '高橋 正男', 'たかはし まさお', 78, '要介護1', '208', '2024-04-10', 1, '歩行器で自立歩行。午後のリハビリ体操に毎日参加。', [['metf', 'ME'], ['cand', 'M']]],

    [201, 2, '田中 静子', 'たなか しずこ', 88, '要介護2', '102', '2021-05-06', 1, '季節の行事への参加意欲が高く、表情も明るい。', [['amlo', 'M'], ['vitd', 'M'], ['mag', 'E']]],
    [202, 2, '伊藤 清', 'いとう きよし', 84, '要介護3', '104', '2022-09-01', 3, '食事摂取量が7割程度に低下。体重を週1回測定し経過観察中。', [['lanso', 'M'], ['rebam', 'MNE'], ['meman', 'E']]],
    [203, 2, '渡辺 ふみ', 'わたなべ ふみ', 93, '要介護4', '201', '2021-04-18', 2, '日中は傾眠傾向があるが、バイタルは安定。', [['done', 'M'], ['furo', 'M'], ['seno', 'B']]],
    [204, 2, '中村 次郎', 'なかむら じろう', 80, '要介護2', '203', '2023-06-12', 1, '囲碁クラブを楽しみにしており、他の入居者との交流も良好。', [['cand', 'M'], ['aspi', 'M'], ['zolp', 'B']]],
    [205, 2, '小林 和子', 'こばやし かずこ', 76, '要介護1', '205', '2025-02-03', 1, '入居後の生活リズムが定着。身の回りのことはほぼ自立。', [['metf', 'ME']]],

    [301, 3, '加藤 茂', 'かとう しげる', 87, '要介護3', '101', '2020-03-25', 3, '夜間の離床が増加。転倒予防のため離床センサーを使用中。', [['meman', 'E'], ['mag', 'ME'], ['zolp', 'B']]],
    [302, 3, '吉田 久子', 'よしだ ひさこ', 90, '要介護2', '106', '2020-05-11', 1, 'ご家族の面会が週2回あり、穏やかに過ごされている。', [['amlo', 'M'], ['vitd', 'M']]],
    [303, 3, '山本 勝', 'やまもと まさる', 83, '要介護2', '202', '2022-11-07', 1, '食事療法を継続中。血糖値は安定している。', [['metf', 'MNE'], ['aspi', 'M']]],

    [401, 4, '松本 千代', 'まつもと ちよ', 89, '要介護3', '102', '2023-09-04', 1, '朝の散歩(介助付き)を日課にしている。', [['amlo', 'M'], ['done', 'M'], ['mag', 'E']]],
    [402, 4, '井上 勇', 'いのうえ いさむ', 81, '要介護2', '105', '2023-10-16', 2, '右膝の痛みの訴えあり。訪問看護と連携し経過観察中。', [['lanso', 'M'], ['rebam', 'MNE']]],
    [403, 4, '木村 節子', 'きむら せつこ', 85, '要介護2', '201', '2024-01-22', 1, '手芸レクリエーションに積極的に参加。', [['cand', 'M'], ['vitd', 'M'], ['seno', 'B']]],
    [404, 4, '林 博', 'はやし ひろし', 79, '要介護1', '204', '2024-07-01', 1, '自室で読書をして過ごすことが多い。', [['metf', 'ME'], ['zolp', 'B']]],

    [501, 5, '斎藤 よし子', 'さいとう よしこ', 92, '要介護4', '101', '2024-03-11', 4, '嚥下機能の低下がみられるため、とろみ食で対応中。むせ込みが増えており、看護師に報告済み。', [['done', 'M'], ['furo', 'M'], ['mag', 'ME']]],
    [502, 5, '清水 実', 'しみず みのる', 80, '要介護2', '103', '2024-05-20', 1, 'リハビリに意欲的。歩行距離が少しずつ伸びている。', [['amlo', 'M'], ['aspi', 'M']]],
    [503, 5, '山口 冨美子', 'やまぐち ふみこ', 86, '要介護3', '202', '2024-08-05', 1, '夜間の睡眠は安定。日中は談話室で過ごす。', [['meman', 'E'], ['lanso', 'M'], ['seno', 'B']]],

    [601, 6, '森 敏夫', 'もり としお', 84, '要介護2', '102', '2025-01-14', 1, '入居3か月を経て生活に慣れてきた。食欲良好。', [['cand', 'M'], ['metf', 'ME']]],
    [602, 6, '池田 ハル', 'いけだ はる', 95, '要介護4', '103', '2025-03-03', 3, '血圧がやや高めで推移。朝夕の測定を継続中。', [['amlo', 'M'], ['furo', 'M'], ['rebam', 'MNE'], ['zolp', 'B']]],
    [603, 6, '橋本 弘子', 'はしもと ひろこ', 77, '要介護1', '201', '2025-06-23', 1, '園芸活動を楽しまれている。', [['vitd', 'M'], ['mag', 'E']]],
    [604, 6, '石川 進', 'いしかわ すすむ', 88, '要介護3', '204', '2025-09-08', 2, '車いすでの移動。会話がはずみ、表情が穏やか。', [['done', 'M'], ['aspi', 'M'], ['seno', 'B']]]
  ];

  var RESIDENTS = RESIDENT_ROWS.map(function (r) {
    return {
      id: r[0], facilityId: r[1], name: r[2], kana: r[3], age: r[4], careLevel: r[5],
      room: r[6], moveInDate: r[7],
      status: { level: r[8], note: r[9], updatedBy: null, updatedAt: null },
      prescriptions: r[10].map(function (rx, i) {
        var timings = rx[1].split('').map(function (c) { return TIMING_CODE[c]; });
        var times = {};
        timings.forEach(function (t) { times[t] = DEFAULT_TIME[t]; });
        return {
          id: r[0] + '-' + (i + 1),
          medicationName: MEDS[rx[0]][0],
          dose: MEDS[rx[0]][1],
          timings: timings,
          times: times,
          note: MED_NOTE[rx[0]] || '',
          addedBy: null, addedAt: null
        };
      })
    };
  });
  // 薬剤名の入力候補
  var MED_SUGGESTIONS = Object.keys(MEDS).map(function (k) { return MEDS[k][0]; });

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
     すべて Promise を返し、REST 実装と同じ形のデータを返す。
     シードデータは変更せず、職員が変更した内容だけを localStorage に保存して重ねる。 */
  function createMockApi() {
    var KEYS = {
      records: 'medicationRecords',
      conditions: 'conditions',        // { residentId: Condition }
      prescriptions: 'prescriptions',  // { residentId: [Prescription] }(変更があった入居者のみ)
      comments: 'comments'             // [Comment]
    };
    var memory = {};  // localStorage が使えない環境用のフォールバック

    var db = {
      get: function (key, fallback) { return key in memory ? memory[key] : storage.get(key, fallback); },
      set: function (key, value) { if (!storage.set(key, value)) memory[key] = value; }
    };

    function respond(value) {
      return new Promise(function (resolve) { setTimeout(function () { resolve(clone(value)); }, 60); });
    }
    function fail(status, msg) { return Promise.reject(new ApiError(status, msg)); }
    function newId(prefix) {
      return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }
    function findSeed(id) { return RESIDENTS.find(function (x) { return x.id === Number(id); }); }

    // シード + 保存済みの変更 = 現在の入居者データ
    function hydrate(seed) {
      var r = clone(seed);
      var cond = db.get(KEYS.conditions, {})[seed.id];
      var rx = db.get(KEYS.prescriptions, {})[seed.id];
      if (cond) r.status = cond;
      if (rx) r.prescriptions = rx;
      return r;
    }
    function savePrescriptions(residentId, list) {
      var all = db.get(KEYS.prescriptions, {});
      all[residentId] = list;
      db.set(KEYS.prescriptions, all);
    }
    function addComment(residentId, fields, session) {
      var c = {
        id: newId('cm'), residentId: Number(residentId),
        category: fields.category, text: fields.text,
        level: fields.level || null, prevLevel: fields.prevLevel || null,
        staffName: session.staffName, createdAt: new Date().toISOString()
      };
      var list = db.get(KEYS.comments, []);
      list.push(c);
      db.set(KEYS.comments, list);
      return c;
    }

    // 処方入力の検証(REST 実装ではサーバー側で同じ検証を行う想定)
    function cleanPrescription(input) {
      var name = String(input.medicationName || '').trim();
      var dose = String(input.dose || '').trim();
      var timings = (input.timings || []).filter(function (t) { return TIMING_LABEL[t]; });
      if (!name) return { error: '薬剤名を入力してください' };
      if (!dose) return { error: '用量を入力してください' };
      if (!timings.length) return { error: '服用タイミングを1つ以上選んでください' };
      var times = {};
      for (var i = 0; i < timings.length; i++) {
        var t = (input.times || {})[timings[i]];
        if (!TIME_RE.test(t || '')) return { error: TIMING_LABEL[timings[i]] + 'の服用時刻を入力してください' };
        times[timings[i]] = t;
      }
      // 表示順を朝→就寝前にそろえる
      timings = TIMINGS.map(function (t) { return t.key; }).filter(function (k) { return timings.indexOf(k) !== -1; });
      return { value: {
        medicationName: name.slice(0, 60), dose: dose.slice(0, 30),
        timings: timings, times: times, note: String(input.note || '').trim().slice(0, 60)
      } };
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
          var rs = RESIDENTS.filter(function (r) { return r.facilityId === f.id; }).map(hydrate);
          return {
            id: f.id, name: f.name, residentCount: rs.length,
            alertCount: rs.filter(function (r) { return r.status.level >= 4; }).length
          };
        }));
      },

      listResidents: function (facilityId) {
        return respond(RESIDENTS.filter(function (r) { return r.facilityId === Number(facilityId); }).map(hydrate));
      },

      getResident: function (residentId) {
        var r = findSeed(residentId);
        return r ? respond(hydrate(r)) : fail(404, '利用者が見つかりません');
      },

      updateCondition: function (residentId, input, session) {
        var seed = findSeed(residentId);
        if (!seed) return fail(404, '利用者が見つかりません');
        var level = Number(input.level);
        var note = String(input.note || '').trim();
        if (!(level >= 1 && level <= 5)) return fail(400, '状態レベルを選んでください');
        if (!note) return fail(400, '状態メモを入力してください');
        var prev = hydrate(seed).status.level;
        var cond = { level: level, note: note.slice(0, 300), updatedBy: session.staffName, updatedAt: new Date().toISOString() };
        var all = db.get(KEYS.conditions, {});
        all[seed.id] = cond;
        db.set(KEYS.conditions, all);
        // 状態の変更履歴は申し送りタイムラインに残す
        addComment(seed.id, { category: 'CONDITION', text: cond.note, level: level, prevLevel: prev }, session);
        return respond(cond);
      },

      createPrescription: function (residentId, input, session) {
        var seed = findSeed(residentId);
        if (!seed) return fail(404, '利用者が見つかりません');
        var c = cleanPrescription(input);
        if (c.error) return fail(400, c.error);
        var rx = c.value;
        rx.id = newId('rx');
        rx.addedBy = session.staffName;
        rx.addedAt = new Date().toISOString();
        var list = hydrate(seed).prescriptions;
        list.push(rx);
        savePrescriptions(seed.id, list);
        return respond(rx);
      },

      updatePrescription: function (residentId, rxId, input, session) {
        var seed = findSeed(residentId);
        if (!seed) return fail(404, '利用者が見つかりません');
        var list = hydrate(seed).prescriptions;
        var cur = list.find(function (p) { return p.id === rxId; });
        if (!cur) return fail(404, '処方が見つかりません');
        var c = cleanPrescription(input);
        if (c.error) return fail(400, c.error);
        Object.keys(c.value).forEach(function (k) { cur[k] = c.value[k]; });
        cur.updatedBy = session.staffName;
        cur.updatedAt = new Date().toISOString();
        savePrescriptions(seed.id, list);
        return respond(cur);
      },

      deletePrescription: function (residentId, rxId) {
        var seed = findSeed(residentId);
        if (!seed) return fail(404, '利用者が見つかりません');
        savePrescriptions(seed.id, hydrate(seed).prescriptions.filter(function (p) { return p.id !== rxId; }));
        return respond(null);
      },

      listComments: function (residentId) {
        return respond(db.get(KEYS.comments, [])
          .filter(function (c) { return c.residentId === Number(residentId); })
          .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; }));
      },

      createComment: function (residentId, input, session) {
        if (!findSeed(residentId)) return fail(404, '利用者が見つかりません');
        var text = String(input.text || '').trim();
        if (!text) return fail(400, 'コメントを入力してください');
        var category = CATEGORY_LABEL[input.category] && input.category !== 'CONDITION' ? input.category : 'GENERAL';
        return respond(addComment(residentId, { category: category, text: text.slice(0, 500) }, session));
      },

      deleteComment: function (id) {
        db.set(KEYS.comments, db.get(KEYS.comments, []).filter(function (c) { return c.id !== id; }));
        return respond(null);
      },

      listMedicationRecords: function (query) {
        var q = query || {};
        var ids = null;
        if (q.facilityId != null) {
          ids = RESIDENTS.filter(function (r) { return r.facilityId === Number(q.facilityId); })
                         .map(function (r) { return r.id; });
        }
        return respond(db.get(KEYS.records, []).filter(function (rec) {
          return (!q.date || rec.date === q.date) &&
                 (!q.from || rec.date >= q.from) && (!q.to || rec.date <= q.to) &&
                 (q.residentId == null || rec.residentId === Number(q.residentId)) &&
                 (!ids || ids.indexOf(rec.residentId) !== -1);
        }));
      },

      // 本番ではサーバーが記録者(認証ユーザー)と時刻を確定させる想定。
      createMedicationRecord: function (input, session) {
        var list = db.get(KEYS.records, []);
        var dup = list.find(function (rec) {
          return rec.date === input.date && rec.residentId === input.residentId &&
                 rec.prescriptionId === input.prescriptionId && rec.timing === input.timing;
        });
        if (dup) return respond(dup); // 二重登録防止(冪等)
        // 後で処方が変更・中止されても記録が読めるよう、投薬時点の薬剤名・用量・予定時刻を一緒に残す
        var seed = findSeed(input.residentId);
        var rx = seed && hydrate(seed).prescriptions.find(function (p) { return p.id === input.prescriptionId; });
        var rec = {
          id: newId('rec'),
          residentId: input.residentId,
          prescriptionId: input.prescriptionId,
          timing: input.timing,
          date: input.date,
          medicationName: rx ? rx.medicationName : null,
          dose: rx ? rx.dose : null,
          scheduledTime: rx ? timeOfRx(rx, input.timing) : null,
          staffName: session.staffName,
          recordedAt: new Date().toISOString()
        };
        list.push(rec);
        db.set(KEYS.records, list);
        return respond(rec);
      },

      deleteMedicationRecord: function (id) {
        db.set(KEYS.records, db.get(KEYS.records, []).filter(function (rec) { return rec.id !== id; }));
        return respond(null);
      },

      resetDemoData: function () {
        Object.keys(KEYS).forEach(function (k) { delete memory[KEYS[k]]; storage.remove(KEYS[k]); });
        return respond(null);
      },

      // バックアップ:このブラウザに保存された全記録を1つのJSONにまとめる
      exportData: function () {
        var data = {};
        Object.keys(KEYS).forEach(function (k) { data[k] = db.get(KEYS[k], k === 'records' || k === 'comments' ? [] : {}); });
        return respond({ app: BACKUP_APP, version: 1, exportedAt: new Date().toISOString(), data: data });
      },

      // 復元:バックアップの内容で現在の記録を置き換える
      importData: function (backup) {
        var d = backup && backup.app === BACKUP_APP && backup.data;
        var isObj = function (v) { return v && typeof v === 'object' && !Array.isArray(v); };
        if (!d || !Array.isArray(d.records) || !Array.isArray(d.comments) || !isObj(d.conditions) || !isObj(d.prescriptions)) {
          return fail(400, 'このファイルは LAGOM のバックアップファイルではないか、内容が壊れています。');
        }
        Object.keys(KEYS).forEach(function (k) { db.set(KEYS[k], d[k]); });
        return respond({ records: d.records.length, comments: d.comments.length });
      }
    };
  }
  var BACKUP_APP = 'lagom-care-demo';
  function timeOfRx(rx, timing) { return (rx.times && rx.times[timing]) || DEFAULT_TIME[timing]; }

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
    var res = function (rid) { return '/residents/' + enc(rid); };

    // 記録者・作成者はサーバー側でトークンから決定するため、body には含めない
    return {
      sourceLabel: 'REST API(' + baseUrl + ')',
      login: function (cred) { return request('POST', '/auth/login', cred); },
      listFacilities: function () { return request('GET', '/facilities', undefined, s()); },
      listResidents: function (fid) { return request('GET', '/facilities/' + enc(fid) + '/residents', undefined, s()); },
      getResident: function (rid) { return request('GET', res(rid), undefined, s()); },
      updateCondition: function (rid, input, session) { return request('PUT', res(rid) + '/condition', input, session); },
      createPrescription: function (rid, input, session) { return request('POST', res(rid) + '/prescriptions', input, session); },
      updatePrescription: function (rid, rxId, input, session) { return request('PUT', res(rid) + '/prescriptions/' + enc(rxId), input, session); },
      deletePrescription: function (rid, rxId) { return request('DELETE', res(rid) + '/prescriptions/' + enc(rxId), undefined, s()); },
      listComments: function (rid) { return request('GET', res(rid) + '/comments', undefined, s()); },
      createComment: function (rid, input, session) { return request('POST', res(rid) + '/comments', input, session); },
      deleteComment: function (id) { return request('DELETE', '/comments/' + enc(id), undefined, s()); },
      listMedicationRecords: function (q) { return request('GET', '/medication-records' + qs(q), undefined, s()); },
      createMedicationRecord: function (input, session) { return request('POST', '/medication-records', input, session); },
      deleteMedicationRecord: function (id) { return request('DELETE', '/medication-records/' + enc(id), undefined, s()); },
      resetDemoData: function () { return Promise.reject(new ApiError(405, 'REST接続時はリセットできません')); },
      // REST 接続時のバックアップはサーバー(DB)側で行う
      exportData: function () { return Promise.reject(new ApiError(405, 'REST接続時はサーバー側でバックアップします')); },
      importData: function () { return Promise.reject(new ApiError(405, 'REST接続時はサーバー側で復元します')); }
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
    residentId: null,
    condForm: false,   // 状態更新フォームを開いているか
    rxForm: null       // null | 'new' | 編集中の処方id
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
  function fmtDateTime(iso) {
    var d = new Date(iso);
    var opts = { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
    return d.toLocaleString('ja-JP', opts);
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
  function levelTag(level) {
    var l = levelInfo(level);
    return '<span class="tag tag-lv lv-' + l.lv + '"><span class="dot" aria-hidden="true"></span>' +
      '<span class="sr-only">状態レベル' + l.lv + ':</span>' + esc(l.label) + '</span>';
  }
  var timeOf = timeOfRx;
  function scheduleText(rx) {
    return rx.timings.map(function (t) { return TIMING_LABEL[t] + ' ' + timeOf(rx, t); }).join(' / ');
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
  // 保存のたびに画面下に「保存しました」を表示(読み上げは announce が担当)
  var toastEl = null, toastTimer = null;
  function saved(msg) {
    announce(msg);
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'sa-toast';
      toastEl.setAttribute('aria-hidden', 'true');
      app.appendChild(toastEl);
    }
    toastEl.innerHTML = '<span class="ck">✓</span><span>' + esc(msg) +
      '<small>自動保存しました ・ ' + esc(fmtTime(new Date().toISOString())) + '</small></span>';
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-show'); }, 3200);
  }
  function dateKeyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function daysAgoKey(n) { var d = new Date(); d.setDate(d.getDate() - n); return dateKeyOf(d); }
  function fmtDateShort(key) {
    var p = key.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
    return p[0] + '/' + p[1] + '/' + p[2] + '(' + '日月火水木金土'.charAt(d.getDay()) + ')';
  }
  function fmtStamp(iso) {
    var d = new Date(iso);
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function focusHeading() {
    var h = root.querySelector('[data-view-heading]');
    if (h) h.focus({ preventScroll: true });
    app.scrollTop = 0;
  }
  function focusEl(selector) {
    var el = selector && root.querySelector(selector);
    if (el) { el.focus(); return true; }
    return false;
  }
  function showError(err) {
    root.innerHTML = '<div class="sa-empty" role="alert">データを読み込めませんでした。' +
      esc(err && err.message ? err.message : '') + '<br><button type="button" class="linkbtn" data-action="retry">再読み込み</button></div>';
  }
  // フォーム内の入力エラー(画面全体は描き直さない)
  function formError(form, msg, field) {
    var box = form.querySelector('.form-err');
    box.textContent = msg;
    box.hidden = false;
    if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
  }
  function clearFormError(form) {
    var box = form.querySelector('.form-err');
    if (box) { box.hidden = true; box.textContent = ''; }
    Array.prototype.forEach.call(form.querySelectorAll('[aria-invalid]'), function (el) { el.removeAttribute('aria-invalid'); });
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

  /* 画面を描き直しても、開いているフォームの入力途中の内容を失わないようにする。
     data-keep="フォーム識別子" が同じフォームにだけ値を戻す。 */
  function snapshotForms() {
    var snap = {};
    Array.prototype.forEach.call(root.querySelectorAll('form[data-keep]'), function (f) {
      var fields = {};
      Array.prototype.forEach.call(f.querySelectorAll('input[id], textarea[id], select[id]'), function (el) {
        fields[el.id] = (el.type === 'checkbox' || el.type === 'radio') ? { c: el.checked } : { v: el.value };
      });
      snap[f.getAttribute('data-keep')] = fields;
    });
    return snap;
  }
  function restoreForms(snap, skip) {
    Object.keys(snap).forEach(function (key) {
      if (skip && skip.indexOf(key) !== -1) return;
      var form = root.querySelector('form[data-keep="' + key + '"]');
      if (!form) return;
      Object.keys(snap[key]).forEach(function (id) {
        var el = form.querySelector('#' + id);
        if (!el) return;
        if ('c' in snap[key][id]) el.checked = snap[key][id].c; else el.value = snap[key][id].v;
      });
    });
    syncTimeInputs();
  }
  // 未選択のタイミングの時刻欄は無効化
  function syncTimeInputs() {
    Array.prototype.forEach.call(root.querySelectorAll('#sa-rx-form input[name="timing"]'), function (cb) {
      var t = root.querySelector('#rx-time-' + cb.value);
      if (t) t.disabled = !cb.checked;
    });
  }

  /* ---- views ---- */
  function renderLogin() {
    root.innerHTML =
      '<div class="login-card">' +
        '<span class="demo-badge">デモ版・架空データ</span>' +
        '<h2 class="sa-h" tabindex="-1" data-view-heading>職員ログイン</h2>' +
        '<p class="sa-sub">デモ版のため認証は行いません。入力した職員名が、服薬記録・申し送りの「記録者」として保存されます。</p>' +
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
      var watchCount = residents.filter(function (r) { return r.status.level >= 3; }).length;

      var cards = residents.map(function (r) {
        var total = doseTotal(r), done = Math.min(doneBy[r.id] || 0, total);
        totalAll += total; doneAll += done;
        return '<li><button type="button" class="res-card lv-' + levelInfo(r.status.level).lv + '" data-action="open-resident" data-id="' + r.id + '">' +
          avatar(r, false) +
          '<span class="meta">' +
            '<span class="kn">' + esc(r.kana) + '</span>' +
            '<span class="nm" style="display:block">' + esc(r.name) + ' 様</span>' +
            '<span class="row">' + levelTag(r.status.level) +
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
              '<span class="fc">入居者 <b>' + f.residentCount + '</b> 名' +
                (f.alertCount ? ' <span class="fac-alert">注意 ' + f.alertCount + '名</span>' : '') + '</span></button>';
          }).join('') +
        '</div>' +
        '<div class="sa-headrow">' +
          '<h3 id="sa-res-h" style="font-size:1.1rem;">' + esc(current.name) + ' の入居者(' + residents.length + '名)</h3>' +
          '<p class="progress">' +
            (watchCount ? '<span class="watch-count">要観察以上 ' + watchCount + '名</span> ・ ' : '') +
            '<span class="' + (totalAll && doneAll >= totalAll ? 'done' : '') + '">拠点全体の本日の投薬:' + doneAll + '/' + totalAll + '</span></p>' +
        '</div>' +
        (residents.length
          ? '<ul class="res-grid" aria-labelledby="sa-res-h">' + cards + '</ul>'
          : '<p class="sa-empty">この拠点の入居者データはありません。</p>') +
        footer();

      if (!focusEl(focusSelector)) focusHeading();
    });
  }

  /* --- 状態レベル(緑→赤のメーター) --- */
  function conditionBlock(r) {
    var c = r.status, l = levelInfo(c.level);
    var meter =
      '<div class="cond-meter" role="img" aria-label="状態レベル ' + l.lv + '/5:' + esc(l.label) + '">' +
        LEVELS.map(function (x) {
          return '<div class="seg lv-' + x.lv + (x.lv === l.lv ? ' is-current' : '') + '">' +
            '<span class="bar"></span><span class="lb">' + esc(x.label) + '</span></div>';
        }).join('') +
      '</div>';
    var body;
    if (state.condForm) {
      body = conditionForm(c);
    } else {
      body =
        '<p class="cond-now lv-' + l.lv + '"><b>レベル' + l.lv + ' ' + esc(l.label) + '</b><span>' + esc(l.desc) + '</span></p>' +
        '<p class="status-note cond-note">' + esc(c.note) + '</p>' +
        '<div class="cond-foot">' +
          '<span class="cond-by">' + (c.updatedAt
            ? '更新:' + esc(c.updatedBy) + ' ・ <time datetime="' + esc(c.updatedAt) + '">' + esc(fmtDateTime(c.updatedAt)) + '</time>'
            : '入居時の記録') + '</span>' +
          '<button type="button" class="btn-sub" data-action="cond-edit" id="sa-cond-edit">状態を更新</button>' +
        '</div>';
    }
    return '<div class="cond" role="group" aria-labelledby="sa-cond-h">' +
      '<h3 class="cond-h" id="sa-cond-h">現在の状態</h3>' + meter + body + '</div>';
  }

  function conditionForm(c) {
    return '<form id="sa-cond-form" class="sa-form" data-keep="cond" novalidate>' +
      '<fieldset class="lv-pick"><legend>状態レベルを選択</legend>' +
        LEVELS.map(function (x) {
          return '<label class="lv-opt lv-' + x.lv + '">' +
            '<input type="radio" name="level" id="cond-lv-' + x.lv + '" value="' + x.lv + '"' + (x.lv === Number(c.level) ? ' checked' : '') + '>' +
            '<span class="lv-chip"><b>' + x.lv + '</b> ' + esc(x.label) + '</span>' +
            '<span class="lv-desc">' + esc(x.desc) + '</span></label>';
        }).join('') +
      '</fieldset>' +
      '<div class="field"><label for="cond-note">状態メモ <span aria-hidden="true">(必須)</span></label>' +
        '<textarea id="cond-note" name="note" rows="3" maxlength="300" required aria-required="true">' + esc(c.note) + '</textarea></div>' +
      '<p class="form-err" role="alert" hidden></p>' +
      '<div class="form-actions"><button type="submit" class="btn-give">保存する</button>' +
        '<button type="button" class="btn-undo" data-action="cond-cancel">キャンセル</button></div>' +
    '</form>';
  }

  /* --- 処方(薬)の追加・編集フォーム --- */
  function prescriptionForm(rx) {
    var isNew = !rx;
    rx = rx || { medicationName: '', dose: '', timings: [], times: {}, note: '' };
    return '<form id="sa-rx-form" class="sa-form rx-form" data-keep="rx:' + esc(isNew ? 'new' : rx.id) + '"' +
        (isNew ? '' : ' data-rx-id="' + esc(rx.id) + '"') + ' aria-labelledby="sa-rx-form-h" novalidate>' +
      '<h4 id="sa-rx-form-h">' + (isNew ? '新しい薬を追加' : '処方を編集:' + esc(rx.medicationName)) + '</h4>' +
      '<div class="rx-fields">' +
        '<div class="field"><label for="rx-name">薬剤名 <span aria-hidden="true">(必須)</span></label>' +
          '<input id="rx-name" name="medicationName" type="text" list="sa-med-list" maxlength="60" autocomplete="off" required aria-required="true" placeholder="例:アムロジピン錠 5mg" value="' + esc(rx.medicationName) + '"></div>' +
        '<div class="field"><label for="rx-dose">用量 <span aria-hidden="true">(必須)</span></label>' +
          '<input id="rx-dose" name="dose" type="text" maxlength="30" autocomplete="off" required aria-required="true" placeholder="例:1錠" value="' + esc(rx.dose) + '"></div>' +
      '</div>' +
      '<fieldset class="tm-pick"><legend>服用タイミングと時刻 <span aria-hidden="true">(1つ以上)</span></legend>' +
        TIMINGS.map(function (t) {
          var on = rx.timings.indexOf(t.key) !== -1;
          return '<div class="tm-row">' +
            '<label class="tm-check"><input type="checkbox" name="timing" id="rx-t-' + t.key + '" value="' + t.key + '"' + (on ? ' checked' : '') + '> ' + t.label + '</label>' +
            '<input type="time" id="rx-time-' + t.key + '" name="time-' + t.key + '" value="' + esc(timeOf(rx, t.key)) + '" aria-label="' + t.label + 'の服用時刻"' + (on ? '' : ' disabled') + '>' +
          '</div>';
        }).join('') +
      '</fieldset>' +
      '<div class="field"><label for="rx-note">服用方法・備考</label>' +
        '<input id="rx-note" name="note" type="text" maxlength="60" autocomplete="off" placeholder="例:食後、粉砕して服用" value="' + esc(rx.note) + '"></div>' +
      '<p class="form-err" role="alert" hidden></p>' +
      '<div class="form-actions"><button type="submit" class="btn-give">' + (isNew ? '追加する' : '保存する') + '</button>' +
        '<button type="button" class="btn-undo" data-action="rx-cancel">キャンセル</button></div>' +
      '<datalist id="sa-med-list">' + MED_SUGGESTIONS.map(function (m) { return '<option value="' + esc(m) + '">'; }).join('') + '</datalist>' +
    '</form>';
  }

  function prescriptionSection(r) {
    var items = r.prescriptions.map(function (rx) {
      if (state.rxForm === rx.id) return '<li class="rx-item is-editing">' + prescriptionForm(rx) + '</li>';
      var by = rx.updatedAt ? '変更:' + esc(rx.updatedBy) + ' ・ ' + esc(fmtDateTime(rx.updatedAt))
             : rx.addedAt ? '追加:' + esc(rx.addedBy) + ' ・ ' + esc(fmtDateTime(rx.addedAt)) : '';
      return '<li class="rx-item">' +
        '<div class="rx-info"><div class="dn">' + esc(rx.medicationName) + (rx.addedAt ? ' <span class="tag tag-new">追加</span>' : '') + '</div>' +
          '<div class="dd">' + esc(rx.dose) + ' ・ ' + esc(scheduleText(rx)) + (rx.note ? ' ・ ' + esc(rx.note) : '') + '</div>' +
          (by ? '<div class="rx-by">' + by + '</div>' : '') + '</div>' +
        '<div class="act">' +
          '<button type="button" class="btn-sub" data-action="rx-edit" data-rx="' + esc(rx.id) + '" aria-label="' + esc(rx.medicationName) + ' の処方を編集">編集</button>' +
          '<button type="button" class="btn-undo" data-action="rx-delete" data-rx="' + esc(rx.id) + '" aria-label="' + esc(rx.medicationName) + ' の処方を中止">中止</button>' +
        '</div></li>';
    }).join('');
    return '<div class="rx-sec" role="group" aria-labelledby="sa-rx-h">' +
      '<div class="med-head"><h3 id="sa-rx-h">処方一覧(' + r.prescriptions.length + '種類)</h3>' +
        (state.rxForm === 'new' ? '' : '<button type="button" class="btn-sub btn-add" data-action="rx-new" id="sa-rx-new">＋ 薬を追加</button>') +
      '</div>' +
      (state.rxForm === 'new' ? prescriptionForm(null) : '') +
      (r.prescriptions.length ? '<ul class="rx-list">' + items + '</ul>' : '<p class="sa-empty">登録されている処方はありません。</p>') +
    '</div>';
  }

  /* --- 申し送り・コメント --- */
  function commentsSection(comments) {
    var me = (Session.get() || {}).staffName;
    var list = comments.map(function (c) {
      var isCond = c.category === 'CONDITION';
      var head = isCond
        ? '<span class="tag tag-lv lv-' + levelInfo(c.level).lv + '"><span class="dot" aria-hidden="true"></span>状態変更</span>' +
          '<span class="cm-change">' + (c.prevLevel && c.prevLevel !== c.level
            ? 'レベル' + c.prevLevel + ' ' + esc(levelInfo(c.prevLevel).label) + ' → '
            : '') + '<b>レベル' + c.level + ' ' + esc(levelInfo(c.level).label) + '</b></span>'
        : '<span class="tag tag-cat cat-' + esc(c.category) + '">' + esc(CATEGORY_LABEL[c.category] || '一般') + '</span>';
      return '<li class="cm">' +
        '<div class="cm-meta">' + head +
          '<span class="cm-by"><b>' + esc(c.staffName) + '</b> ・ <time datetime="' + esc(c.createdAt) + '">' + esc(fmtDateTime(c.createdAt)) + '</time></span>' +
          (!isCond && c.staffName === me
            ? '<button type="button" class="btn-undo" data-action="cm-delete" data-id="' + esc(c.id) + '" aria-label="' + esc(fmtDateTime(c.createdAt)) + ' のコメントを削除">削除</button>'
            : '') +
        '</div>' +
        '<p class="cm-text">' + esc(c.text) + '</p></li>';
    }).join('');

    return '<section class="panel cm-panel" aria-labelledby="sa-cm-h">' +
      '<div class="med-head"><h3 id="sa-cm-h">申し送り・コメント</h3><span class="progress">' + comments.length + '件</span></div>' +
      '<p class="sa-sub">服薬時の様子、体調の変化、ご家族への連絡などを記録します。状態レベルを更新した内容も、ここに自動で残ります。</p>' +
      '<form id="sa-cm-form" class="sa-form cm-form" data-keep="cm" novalidate>' +
        '<div class="cm-row">' +
          '<div class="field cm-cat"><label for="cm-category">分類</label>' +
            '<select id="cm-category" name="category">' +
              COMMENT_CATEGORIES.map(function (c) { return '<option value="' + c.key + '">' + c.label + '</option>'; }).join('') +
            '</select></div>' +
          '<div class="field cm-body"><label for="cm-text">コメント <span aria-hidden="true">(必須)</span></label>' +
            '<textarea id="cm-text" name="text" rows="3" maxlength="500" required aria-required="true" placeholder="例:朝の薬を飲む際にむせ込みあり。とろみをつけて再度服薬し、問題なく完了。"></textarea></div>' +
        '</div>' +
        '<p class="form-err" role="alert" hidden></p>' +
        '<div class="form-actions"><button type="submit" class="btn-give">記録する</button></div>' +
      '</form>' +
      (comments.length
        ? '<ol class="cm-list" aria-label="記録(新しい順)">' + list + '</ol>'
        : '<p class="sa-empty">まだ記録はありません。</p>') +
    '</section>';
  }

  /* --- 記録の出力(印刷・Excel・Word・テキスト) --- */
  var EXPORT_RANGES = [
    { key: 'today', label: '本日のみ', days: 0 },
    { key: '7',     label: '過去7日間', days: 6 },
    { key: '30',    label: '過去30日間', days: 29 },
    { key: 'all',   label: 'すべての期間', days: null }
  ];
  var EXPORT_PARTS = [
    { key: 'profile',  label: '基本情報・現在の状態' },
    { key: 'rx',       label: '処方一覧(服用時刻)' },
    { key: 'records',  label: '服薬記録' },
    { key: 'comments', label: '申し送り・コメント' }
  ];
  var EXPORT_FORMATS = [
    { key: 'print', label: '印刷・PDF保存', hint: 'プリンターで印刷、または「PDFに保存」' },
    { key: 'xlsx',  label: 'Excel(.xlsx)',  hint: '集計・絞り込み・月次管理に' },
    { key: 'docx',  label: 'Word(.docx)',   hint: '報告書として編集・共有に' },
    { key: 'txt',   label: 'テキスト(.txt)', hint: 'メールやメモに貼り付け' }
  ];

  function exportSection() {
    return '<section class="panel ex-panel" aria-labelledby="sa-ex-h">' +
      '<div class="med-head"><h3 id="sa-ex-h">記録の印刷・ファイル保存</h3></div>' +
      '<p class="sa-sub">登録・確認した内容は、その都度このブラウザに自動保存されています。紙での保管や、医師・ご家族・ケアマネージャーへの共有にお使いください。</p>' +
      '<form id="sa-ex-form" class="sa-form ex-form" data-keep="ex" novalidate>' +
        '<div class="ex-opts">' +
          '<div class="field"><label for="ex-range">期間</label><select id="ex-range" name="range">' +
            EXPORT_RANGES.map(function (r) { return '<option value="' + r.key + '"' + (r.key === '7' ? ' selected' : '') + '>' + r.label + '</option>'; }).join('') +
          '</select></div>' +
          '<fieldset class="ex-parts"><legend>含める内容</legend>' +
            EXPORT_PARTS.map(function (p) {
              return '<label class="tm-check"><input type="checkbox" id="ex-p-' + p.key + '" name="part" value="' + p.key + '" checked> ' + p.label + '</label>';
            }).join('') +
          '</fieldset>' +
        '</div>' +
        '<p class="form-err" role="alert" hidden></p>' +
        '<div class="ex-btns">' +
          EXPORT_FORMATS.map(function (f) {
            return '<button type="button" class="ex-btn ex-' + f.key + '" data-action="export" data-format="' + f.key + '">' +
              '<b>' + f.label + '</b><small>' + f.hint + '</small></button>';
          }).join('') +
        '</div>' +
      '</form>' +
    '</section>';
  }

  // 出力内容を形式に依存しない「レポート」にまとめる(変換は staff-export.js)
  function buildReport(r, facility, records, comments, range, parts) {
    var session = Session.get() || {};
    var now = new Date().toISOString();
    var from = range.days == null ? null : daysAgoKey(range.days);
    var to = todayKey();
    var rangeText = range.days == null ? 'すべての期間'
      : range.days === 0 ? '本日(' + fmtDateShort(to) + ')'
      : range.label + '(' + fmtDateShort(from) + ' 〜 ' + fmtDateShort(to) + ')';
    var rxById = {};
    r.prescriptions.forEach(function (p) { rxById[p.id] = p; });
    var timingOrder = TIMINGS.map(function (t) { return t.key; });
    var l = levelInfo(r.status.level);
    var sections = [];

    if (parts.profile) {
      sections.push({ heading: '基本情報', type: 'kv', rows: [
        ['氏名', r.name + ' 様'], ['ふりがな', r.kana], ['拠点', facility.name], ['居室', r.room + '号室'],
        ['年齢', r.age + '歳'], ['要介護度', r.careLevel], ['入居日', fmtDateShort(r.moveInDate) + '(' + stayLength(r.moveInDate) + ')']
      ] });
      sections.push({ heading: '現在の状態', type: 'kv', rows: [
        ['状態レベル', 'レベル' + l.lv + '/5 ' + l.label + '(' + l.desc + ')'],
        ['状態メモ', r.status.note],
        ['最終更新', r.status.updatedAt ? r.status.updatedBy + ' ・ ' + fmtStamp(r.status.updatedAt) : '入居時の記録']
      ] });
    }
    if (parts.rx) {
      sections.push({ heading: '処方一覧', type: 'table', empty: '登録されている処方はありません',
        columns: [{ label: '薬剤名', width: 24 }, { label: '用量', width: 8 }, { label: '服用タイミング・時刻', width: 22 },
                  { label: '服用方法・備考', width: 14 }, { label: '追加・変更', width: 18 }],
        rows: r.prescriptions.map(function (p) {
          return [p.medicationName, p.dose, scheduleText(p), p.note || '',
            p.updatedAt ? '変更 ' + p.updatedBy + ' ' + fmtStamp(p.updatedAt) : p.addedAt ? '追加 ' + p.addedBy + ' ' + fmtStamp(p.addedAt) : ''];
        }) });
    }
    if (parts.records) {
      var recs = records.slice().sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        var ta = timingOrder.indexOf(a.timing), tb = timingOrder.indexOf(b.timing);
        return ta !== tb ? ta - tb : (a.recordedAt < b.recordedAt ? -1 : 1);
      });
      sections.push({ heading: '服薬記録', type: 'table', empty: 'この期間の服薬記録はありません',
        columns: [{ label: '日付', width: 13 }, { label: '時間帯', width: 7 }, { label: '予定時刻', width: 8 },
                  { label: '薬剤名', width: 24 }, { label: '用量', width: 8 }, { label: '投薬時刻', width: 8 }, { label: '記録者', width: 12 }],
        rows: recs.map(function (rec) {
          var p = rxById[rec.prescriptionId];
          return [fmtDateShort(rec.date), TIMING_LABEL[rec.timing] || rec.timing,
            rec.scheduledTime || (p ? timeOf(p, rec.timing) : ''),
            rec.medicationName || (p ? p.medicationName : '(中止済みの処方)'),
            rec.dose || (p ? p.dose : ''), fmtTime(rec.recordedAt), rec.staffName];
        }) });
    }
    if (parts.comments) {
      var cms = comments.filter(function (c) {
        var k = dateKeyOf(new Date(c.createdAt));
        return (!from || k >= from) && k <= to;
      }).slice().reverse();  // 印刷物は古い順の方が経過を追いやすい
      sections.push({ heading: '申し送り・コメント', type: 'table', empty: 'この期間の記録はありません',
        columns: [{ label: '日時', width: 15 }, { label: '分類', width: 8 }, { label: '記録者', width: 12 }, { label: '内容', width: 50 }],
        rows: cms.map(function (c) {
          var text = c.category === 'CONDITION'
            ? '状態変更:' + (c.prevLevel && c.prevLevel !== c.level ? 'レベル' + c.prevLevel + ' ' + levelInfo(c.prevLevel).label + ' → ' : '') +
              'レベル' + c.level + ' ' + levelInfo(c.level).label + '\n' + c.text
            : c.text;
          return [fmtStamp(c.createdAt), CATEGORY_LABEL[c.category] || '一般', c.staffName, text];
        }) });
    }

    return {
      title: '利用者記録 ' + r.name + ' 様',
      meta: [['拠点・居室', facility.name + ' ' + r.room + '号室'], ['期間', rangeText],
             ['出力日時', fmtStamp(now)], ['出力者', session.staffName || '']],
      notice: '※デモ版で作成した架空のデータです。実在の人物・処方とは関係ありません。',
      sections: sections,
      fileBase: r.name.replace(/\s+/g, '') + '様_記録_' + to.replace(/-/g, '')
    };
  }

  function handleExport(btn) {
    var form = root.querySelector('#sa-ex-form');
    var format = btn.getAttribute('data-format');
    var range = EXPORT_RANGES.find(function (x) { return x.key === form.querySelector('#ex-range').value; }) || EXPORT_RANGES[1];
    var parts = {}, any = false;
    Array.prototype.forEach.call(form.querySelectorAll('input[name="part"]'), function (cb) { parts[cb.value] = cb.checked; any = any || cb.checked; });
    clearFormError(form);
    if (!any) return formError(form, '含める内容を1つ以上選んでください。', form.querySelector('input[name="part"]'));
    if (!window.LagomExport) return formError(form, '出力機能(staff-export.js)を読み込めませんでした。');

    var from = range.days == null ? null : daysAgoKey(range.days);
    busy = true;
    var label = btn.querySelector('b').textContent;
    btn.querySelector('b').textContent = '作成中…';
    Promise.all([
      api.getResident(state.residentId),
      api.listFacilities(),
      api.listMedicationRecords({ residentId: state.residentId, from: from, to: todayKey() }),
      api.listComments(state.residentId)
    ]).then(function (res) {
      var r = res[0];
      var facility = res[1].find(function (f) { return f.id === r.facilityId; }) || { name: '' };
      var report = buildReport(r, facility, res[2], res[3], range, parts);
      var X = window.LagomExport;
      if (format === 'print') { X.print(report); announce('印刷画面を開きました。「PDFに保存」を選ぶとPDFファイルになります。'); }
      else if (format === 'xlsx') { X.download(X.toXlsx(report), report.fileBase + '.xlsx', X.MIME.xlsx); announce('Excelファイルを保存しました'); }
      else if (format === 'docx') { X.download(X.toDocx(report), report.fileBase + '.docx', X.MIME.docx); announce('Wordファイルを保存しました'); }
      else if (format === 'txt')  { X.download(X.toText(report), report.fileBase + '.txt', X.MIME.txt); announce('テキストファイルを保存しました'); }
    }).catch(function (err) {
      formError(form, 'ファイルを作成できませんでした。' + (err && err.message ? err.message : ''));
    }).then(function () {
      btn.querySelector('b').textContent = label;
      busy = false;
    });
  }

  /* --- バックアップ・復元(このブラウザの全記録) --- */
  function backupBar() {
    if (CONFIG.dataSource !== 'mock') return '';
    var last = storage.get('lastBackup', null);
    var stale = !last || (Date.now() - new Date(last).getTime()) > 7 * 864e5;
    return '<div class="bk-bar' + (stale ? ' is-stale' : '') + '">' +
      '<div class="bk-text"><b>データの保存先:このブラウザ(自動保存)</b>' +
        '<span>最終バックアップ:' + (last ? esc(fmtStamp(last)) : '未実施') +
        (stale ? ' ― ブラウザの履歴削除やPCの故障に備えて、週1回のバックアップをおすすめします。' : '') + '</span></div>' +
      '<div class="bk-btns">' +
        '<button type="button" class="btn-sub" data-action="backup">バックアップを保存</button>' +
        '<button type="button" class="btn-sub" data-action="restore">バックアップから復元</button>' +
        '<input type="file" id="sa-restore-file" accept=".json,application/json" hidden>' +
      '</div></div>';
  }

  function doBackup() {
    busy = true;
    api.exportData().then(function (backup) {
      var stamp = fmtStamp(backup.exportedAt).replace(/[\/: ]/g, '');
      window.LagomExport.download(JSON.stringify(backup, null, 2), 'LAGOM_バックアップ_' + stamp + '.json', window.LagomExport.MIME.json);
      storage.set('lastBackup', backup.exportedAt);
      saved('バックアップファイルを保存しました');
      return render({ keepFocus: true, focusSelector: '[data-action="backup"]' });
    }).catch(showError).then(function () { busy = false; });
  }

  function doRestore(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = JSON.parse(String(reader.result).replace(/^﻿/, '')); }
      catch (e) { window.alert('ファイルを読み込めませんでした。バックアップ(.json)ファイルを選んでください。'); return; }
      var when = data && data.exportedAt ? fmtStamp(data.exportedAt) : '不明';
      if (!window.confirm('バックアップ(' + when + ' 作成)から復元します。\n現在このブラウザにある記録は、バックアップの内容に置き換わります。よろしいですか?')) return;
      busy = true;
      api.importData(data).then(function (n) {
        state.condForm = false; state.rxForm = null;
        root.innerHTML = '';
        saved('バックアップから復元しました(服薬記録 ' + n.records + '件・コメント ' + n.comments + '件)');
        return render();
      }).catch(function (err) {
        if (err && err.status === 400) window.alert(err.message); else showError(err);
      }).then(function () { busy = false; });
    };
    reader.readAsText(file);
  }

  function renderResident(opts) {
    opts = opts || {};
    var date = todayKey();
    return Promise.all([
      api.getResident(state.residentId),
      api.listMedicationRecords({ date: date, residentId: state.residentId }),
      api.listFacilities(),
      api.listComments(state.residentId)
    ]).then(function (res) {
      var r = res[0], records = res[1], comments = res[3];
      var facility = res[2].find(function (f) { return f.id === r.facilityId; }) || { name: '' };
      if (state.rxForm && state.rxForm !== 'new' &&
          !r.prescriptions.some(function (p) { return p.id === state.rxForm; })) state.rxForm = null;
      var recBy = {};
      records.forEach(function (rec) { recBy[rec.prescriptionId + '|' + rec.timing] = rec; });
      var total = doseTotal(r), done = 0;

      var slots = TIMINGS.map(function (t) {
        var rows = r.prescriptions
          .filter(function (rx) { return rx.timings.indexOf(t.key) !== -1; })
          .sort(function (a, b) { return timeOf(a, t.key) < timeOf(b, t.key) ? -1 : 1; });
        if (!rows.length) return '';
        return '<div class="slot" role="group" aria-labelledby="slot-' + t.key + '">' +
          '<h4 id="slot-' + t.key + '">' + t.label + '</h4>' +
          rows.map(function (rx) {
            var key = rx.id + '|' + t.key;
            var rec = recBy[key];
            var at = timeOf(rx, t.key);
            var what = t.label + ' ' + at + ' ' + rx.medicationName;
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
              '<time class="dt" datetime="' + esc(at) + '">' + esc(at) + '</time>' +
              '<div class="dinfo"><div class="dn">' + esc(rx.medicationName) + '</div><div class="dd">' + esc(rx.dose) +
                (rx.note ? ' ・ ' + esc(rx.note) : '') + '</div></div>' +
              '<div class="act">' + action + '</div></div>';
          }).join('') +
        '</div>';
      }).join('');

      var snap = snapshotForms();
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
            conditionBlock(r) +
            '<dl class="facts">' +
              '<dt>拠点</dt><dd>' + esc(facility.name) + '</dd>' +
              '<dt>入居日</dt><dd><time datetime="' + esc(r.moveInDate) + '">' + esc(fmtDateLong(r.moveInDate)) + '</time><br><span class="status-note">' + esc(stayLength(r.moveInDate)) + '</span></dd>' +
              '<dt>年齢</dt><dd>' + esc(r.age) + '歳</dd>' +
              '<dt>要介護度</dt><dd>' + esc(r.careLevel) + '</dd>' +
            '</dl>' +
          '</section>' +
          '<section class="panel" aria-labelledby="sa-med-h">' +
            '<div class="med-head"><h3 id="sa-med-h">本日の服薬スケジュール</h3>' +
              '<span class="progress' + (total && done >= total ? ' done' : '') + '" id="sa-med-progress">' + done + '/' + total + ' 投薬済み</span></div>' +
            '<p class="sa-sub"><time datetime="' + date + '">' + esc(fmtDateLong(date)) + '</time> ・ 「投薬済み」を押すと記録者と時刻が保存されます。</p>' +
            (slots || '<p class="sa-empty">本日の服薬予定はありません。</p>') +
            prescriptionSection(r) +
            '<p class="med-note">※薬剤名・用量はUI確認用のサンプルです。実在の処方・医療的判断とは関係ありません。</p>' +
          '</section>' +
        '</div>' +
        commentsSection(comments) +
        exportSection() +
        footer();
      restoreForms(snap, opts.resetForms);

      if (opts.focusKey) {
        if (!focusEl('[data-key="' + opts.focusKey + '"]')) focusHeading();
      } else if (opts.focusSelector) {
        if (!focusEl(opts.focusSelector)) focusHeading();
      } else if (!opts.keepFocus) {
        focusHeading();
      }
      return { resident: r, done: done, total: total };
    });
  }

  function footer() {
    return backupBar() + '<div class="sa-foot"><span>データ取得元:' + esc(api.sourceLabel) + '</span>' +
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

  // フォーム送信の共通処理:二重送信を防ぎ、APIの入力エラーはフォーム内に表示する
  function submitWith(form, call, after) {
    if (busy) return;
    clearFormError(form);
    busy = true;
    var btn = form.querySelector('button[type="submit"]');
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = '保存中…';
    call().then(after).catch(function (err) {
      if (err && err.status === 400 && form.isConnected) {
        btn.disabled = false; btn.textContent = label;
        formError(form, err.message);
      } else {
        showError(err);
      }
    }).then(function () { busy = false; });
  }

  function handleConditionSubmit(form) {
    var picked = form.querySelector('input[name="level"]:checked');
    var noteEl = form.querySelector('#cond-note');
    clearFormError(form);
    if (!picked) return formError(form, '状態レベルを選んでください。', form.querySelector('input[name="level"]'));
    if (!noteEl.value.trim()) return formError(form, '状態メモを入力してください。', noteEl);
    submitWith(form, function () {
      return api.updateCondition(state.residentId, { level: Number(picked.value), note: noteEl.value }, Session.get());
    }, function (c) {
      state.condForm = false;
      return renderResident({ focusSelector: '#sa-cond-edit', resetForms: ['cond'] }).then(function () {
        var l = levelInfo(c.level);
        saved('状態をレベル' + l.lv + '「' + l.label + '」に更新しました');
      });
    });
  }

  function handlePrescriptionSubmit(form) {
    var rxId = form.getAttribute('data-rx-id');
    var nameEl = form.querySelector('#rx-name');
    var doseEl = form.querySelector('#rx-dose');
    var timings = [], times = {}, badTime = null;
    Array.prototype.forEach.call(form.querySelectorAll('input[name="timing"]:checked'), function (cb) {
      var t = form.querySelector('#rx-time-' + cb.value);
      timings.push(cb.value);
      times[cb.value] = t.value;
      if (!badTime && !TIME_RE.test(t.value)) badTime = t;
    });
    clearFormError(form);
    if (!nameEl.value.trim()) return formError(form, '薬剤名を入力してください。', nameEl);
    if (!doseEl.value.trim()) return formError(form, '用量を入力してください。', doseEl);
    if (!timings.length) return formError(form, '服用タイミングを1つ以上選んでください。', form.querySelector('input[name="timing"]'));
    if (badTime) return formError(form, '服用時刻を入力してください。', badTime);

    var input = { medicationName: nameEl.value, dose: doseEl.value, timings: timings, times: times, note: form.querySelector('#rx-note').value };
    var session = Session.get();
    submitWith(form, function () {
      return rxId
        ? api.updatePrescription(state.residentId, rxId, input, session)
        : api.createPrescription(state.residentId, input, session);
    }, function (rx) {
      state.rxForm = null;
      return renderResident({ focusSelector: '[data-action="rx-edit"][data-rx="' + rx.id + '"]', resetForms: ['rx:new', 'rx:' + rx.id] })
        .then(function () {
          saved(rx.medicationName + (rxId ? ' の処方を更新しました。' : ' を追加しました。') + scheduleText(rx));
        });
    });
  }

  function handleCommentSubmit(form) {
    var textEl = form.querySelector('#cm-text');
    clearFormError(form);
    if (!textEl.value.trim()) return formError(form, 'コメントを入力してください。', textEl);
    var input = { category: form.querySelector('#cm-category').value, text: textEl.value };
    submitWith(form, function () {
      return api.createComment(state.residentId, input, Session.get());
    }, function () {
      return renderResident({ focusSelector: '#cm-text', resetForms: ['cm'] }).then(function () {
        saved('コメントを記録しました');
      });
    });
  }

  root.addEventListener('submit', function (e) {
    var id = e.target.id;
    if (id === 'sa-login') { e.preventDefault(); handleLoginSubmit(e.target); }
    else if (id === 'sa-cond-form') { e.preventDefault(); handleConditionSubmit(e.target); }
    else if (id === 'sa-rx-form') { e.preventDefault(); handlePrescriptionSubmit(e.target); }
    else if (id === 'sa-cm-form') { e.preventDefault(); handleCommentSubmit(e.target); }
  });

  root.addEventListener('change', function (e) {
    if (e.target.name === 'timing') syncTimeInputs();
    else if (e.target.id === 'sa-restore-file') { doRestore(e.target.files[0]); e.target.value = ''; }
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
      state.condForm = false;
      state.rxForm = null;
      root.innerHTML = '';  // 別の入居者のフォーム内容を引き継がない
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
          saved(TIMING_LABEL[rec.timing] + 'の薬を投薬済みとして記録しました。記録者 ' + rec.staffName +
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
        .then(function () { saved('投薬記録を取り消しました'); })
        .catch(showError).then(function () { busy = false; });
    }

    else if (action === 'cond-edit') {
      state.condForm = true;
      renderResident({ focusSelector: '#sa-cond-form input[name="level"]:checked' }).catch(showError);
    }
    else if (action === 'cond-cancel') {
      state.condForm = false;
      renderResident({ focusSelector: '#sa-cond-edit', resetForms: ['cond'] }).catch(showError);
    }

    else if (action === 'rx-new' || action === 'rx-edit') {
      state.rxForm = action === 'rx-new' ? 'new' : btn.getAttribute('data-rx');
      renderResident({ focusSelector: '#rx-name' }).catch(showError);
    }
    else if (action === 'rx-cancel') {
      var was = state.rxForm;
      state.rxForm = null;
      renderResident({
        focusSelector: was === 'new' ? '#sa-rx-new' : '[data-action="rx-edit"][data-rx="' + was + '"]',
        resetForms: ['rx:' + was]
      }).catch(showError);
    }
    else if (action === 'rx-delete') {
      if (!window.confirm('この薬の処方を中止し、服薬スケジュールから外しますか?\n(これまでの投薬記録は残ります)')) return;
      busy = true;
      api.deletePrescription(state.residentId, btn.getAttribute('data-rx'))
        .then(function () { return renderResident({ focusSelector: '#sa-rx-new' }); })
        .then(function () { saved('処方を中止しました'); })
        .catch(showError).then(function () { busy = false; });
    }

    else if (action === 'cm-delete') {
      if (!window.confirm('このコメントを削除しますか?')) return;
      busy = true;
      api.deleteComment(btn.getAttribute('data-id'))
        .then(function () { return renderResident({ focusSelector: '#cm-text' }); })
        .then(function () { saved('コメントを削除しました'); })
        .catch(showError).then(function () { busy = false; });
    }

    else if (action === 'reset') {
      if (!window.confirm('このブラウザに保存されたデモの記録(投薬記録・状態・処方の変更・コメント)をすべて削除しますか?')) return;
      state.condForm = false; state.rxForm = null;
      api.resetDemoData().then(function () { announce('デモ記録をリセットしました'); return render(); }).catch(showError);
    }

    else if (action === 'export') { handleExport(btn); }
    else if (action === 'backup') { doBackup(); }
    else if (action === 'restore') { var fi = root.querySelector('#sa-restore-file'); if (fi) fi.click(); }

    else if (action === 'retry') { render(); }
  });

  logoutBtn.addEventListener('click', function () {
    Session.clear();
    state.view = 'login';
    state.residentId = null;
    state.condForm = false; state.rxForm = null;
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
    // フォーム入力中の Esc はダイアログを閉じない(入力内容の消失を防ぐ)
    if (e.key === 'Escape' && !e.target.closest('form')) { e.preventDefault(); requestClose(); }
  });

  if (location.hash === '#staff') openApp();
})();

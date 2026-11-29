/* =====================================================================
   LAGOM 職員向けデモ:記録の出力(印刷 / Excel / Word / テキスト)
   ---------------------------------------------------------------------
   外部ライブラリなし。共通の「レポート」データを各形式に変換する。

   レポートの形:
     {
       title: '利用者記録 斎藤 よし子 様',
       meta:  [['期間', '過去7日間'], ['出力日時', '…'], …],
       notice: '※デモ版・架空データ…',
       sections: [
         { heading: '基本情報', type: 'kv', rows: [['氏名', '…'], …] },
         { heading: '服薬記録', type: 'table',
           columns: [{ label: '日付', width: 14 }, …],   // width = 文字数の目安
           rows: [['2026/11/29(日)', …], …], empty: '記録はありません' }
       ]
     }

   公開API(window.LagomExport):
     toXlsx(report) → Uint8Array   Excel(.xlsx。セクションごとにシート)
     toDocx(report) → Uint8Array   Word(.docx。A4縦)
     toText(report) → string       テキスト(BOM付きUTF-8・CRLFで保存)
     toHtml(report) → string       印刷用HTML
     print(report)                 印刷ダイアログを開く(「PDFに保存」も可)
     download(data, filename, mime)
   ===================================================================== */
(function (global) {
  'use strict';

  var utf8 = new TextEncoder();

  /* ---------- 共通 ---------- */
  function xml(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  var esc = xml;

  function concat(parts) {
    var len = parts.reduce(function (n, p) { return n + p.length; }, 0);
    var out = new Uint8Array(len), off = 0;
    parts.forEach(function (p) { out.set(p, off); off += p.length; });
    return out;
  }

  // 表として扱うための正規化(kv も 2列の表にできる)
  function asTable(sec) {
    if (sec.type === 'kv') {
      return { columns: [{ label: '項目', width: 12 }, { label: '内容', width: 50 }], rows: sec.rows };
    }
    return { columns: sec.columns, rows: sec.rows };
  }

  /* ---------- ZIP(無圧縮)。xlsx / docx の入れ物 ---------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function zip(files) {
    var now = new Date();
    var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    var locals = [], centrals = [], offset = 0;

    files.forEach(function (f) {
      var name = utf8.encode(f.name);
      var data = typeof f.data === 'string' ? utf8.encode(f.data) : f.data;
      var crc = crc32(data);

      var lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true);        // ファイル名は UTF-8
      lh.setUint16(8, 0, true);             // 無圧縮
      lh.setUint16(10, dosTime, true);
      lh.setUint16(12, dosDate, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);

      var ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);

      locals.push(new Uint8Array(lh.buffer), name, data);
      centrals.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    });

    var cdSize = centrals.reduce(function (n, a) { return n + a.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true);
    end.setUint32(16, offset, true);
    return concat(locals.concat(centrals, [new Uint8Array(end.buffer)]));
  }

  var XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  var REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  var OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

  /* ---------- Excel(.xlsx) ---------- */
  var XLSX_STYLES = XML_HEAD +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="3">' +
      '<font><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font>' +
      '<font><b/><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font>' +
      '<font><b/><sz val="14"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font>' +
    '</fonts>' +
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE3F2E5"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFBDBDBD"/></left><right style="thin"><color rgb="FFBDBDBD"/></right>' +
      '<top style="thin"><color rgb="FFBDBDBD"/></top><bottom style="thin"><color rgb="FFBDBDBD"/></bottom><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +                                                       // 0 標準
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +           // 1 見出し行
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' + // 2 本文
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +                                         // 3 タイトル
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  function colName(i) {
    var s = ''; i += 1;
    while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }
  function sheetName(name, used) {
    var base = String(name).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 28) || 'Sheet';
    var n = base, i = 2;
    while (used[n]) n = base + i++;
    used[n] = true;
    return n;
  }
  function cell(ref, value, style) {
    if (value == null || value === '') return '<c r="' + ref + '" s="' + style + '"/>';
    return '<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
  }
  function sheetXml(report, sec) {
    var t = asTable(sec);
    var rows = [];
    rows.push([{ v: sec.heading + ' ― ' + report.title, s: 3 }]);
    rows.push([{ v: report.meta.map(function (m) { return m[0] + ':' + m[1]; }).join('   '), s: 0 }]);
    rows.push(t.columns.map(function (c) { return { v: c.label, s: 1 }; }));
    var body = t.rows.length ? t.rows : [[sec.empty || '記録はありません']];
    body.forEach(function (r) { rows.push(r.map(function (v) { return { v: v, s: 2 }; })); });
    if (report.notice) { rows.push([]); rows.push([{ v: report.notice, s: 0 }]); }

    var lastDataRow = 3 + body.length;
    var cols = t.columns.map(function (c, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Math.round((c.width || 14) * 1.7 + 2) + '" customWidth="1"/>';
    }).join('');
    var data = rows.map(function (r, ri) {
      return '<row r="' + (ri + 1) + '">' + r.map(function (c, ci) { return cell(colName(ci) + (ri + 1), c.v, c.s); }).join('') + '</row>';
    }).join('');
    return XML_HEAD +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="' + OFFICE_REL + '">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="18"/>' +
      '<cols>' + cols + '</cols>' +
      '<sheetData>' + data + '</sheetData>' +
      (t.rows.length ? '<autoFilter ref="A3:' + colName(t.columns.length - 1) + lastDataRow + '"/>' : '') +
      '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
      '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
      '</worksheet>';
  }
  function toXlsx(report) {
    var used = {};
    var sheets = report.sections.map(function (sec) { return { name: sheetName(sec.heading, used), xml: sheetXml(report, sec) }; });
    var files = [
      { name: '[Content_Types].xml', data: XML_HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets.map(function (s, i) {
          return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
        }).join('') + '</Types>' },
      { name: '_rels/.rels', data: XML_HEAD + '<Relationships xmlns="' + REL_NS + '">' +
        '<Relationship Id="rId1" Type="' + OFFICE_REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: XML_HEAD +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="' + OFFICE_REL + '"><sheets>' +
        sheets.map(function (s, i) { return '<sheet name="' + xml(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
        '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: XML_HEAD + '<Relationships xmlns="' + REL_NS + '">' +
        sheets.map(function (s, i) {
          return '<Relationship Id="rId' + (i + 1) + '" Type="' + OFFICE_REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
        }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + OFFICE_REL + '/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: XLSX_STYLES }
    ];
    sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: s.xml }); });
    return zip(files);
  }

  /* ---------- Word(.docx) ---------- */
  var PAGE_W = 11906, PAGE_H = 16838, MARGIN = 1134, CONTENT_W = PAGE_W - MARGIN * 2;
  var FONT = '<w:rFonts w:ascii="Yu Gothic" w:eastAsia="游ゴシック" w:hAnsi="Yu Gothic" w:hint="eastAsia"/>';

  function run(text, o) {
    o = o || {};
    var props = FONT + (o.bold ? '<w:b/>' : '') + (o.color ? '<w:color w:val="' + o.color + '"/>' : '') +
      '<w:sz w:val="' + (o.size || 21) + '"/><w:szCs w:val="' + (o.size || 21) + '"/>';
    var parts = String(text == null ? '' : text).split('\n');
    return '<w:r><w:rPr>' + props + '</w:rPr>' +
      parts.map(function (p, i) { return (i ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + xml(p) + '</w:t>'; }).join('') +
      '</w:r>';
  }
  function para(runs, o) {
    o = o || {};
    return '<w:p><w:pPr>' + (o.keepNext ? '<w:keepNext/>' : '') +
      '<w:spacing w:before="' + (o.before || 0) + '" w:after="' + (o.after == null ? 80 : o.after) + '"/></w:pPr>' + runs + '</w:p>';
  }
  function docxTable(t, empty) {
    var total = t.columns.reduce(function (n, c) { return n + (c.width || 14); }, 0);
    var widths = t.columns.map(function (c) { return Math.floor(CONTENT_W * (c.width || 14) / total); });
    var border = function (side) { return '<w:' + side + ' w:val="single" w:sz="4" w:space="0" w:color="BDBDBD"/>'; };
    var tc = function (text, i, head) {
      return '<w:tc><w:tcPr><w:tcW w:w="' + widths[i] + '" w:type="dxa"/>' +
        (head ? '<w:shd w:val="clear" w:color="auto" w:fill="E3F2E5"/>' : '') + '</w:tcPr>' +
        para(run(text, { bold: head, size: 18 }), { after: 0 }) + '</w:tc>';
    };
    var rows = t.rows.length ? t.rows : null;
    var out = '<w:tbl><w:tblPr><w:tblW w:w="' + CONTENT_W + '" w:type="dxa"/>' +
      '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('') + '</w:tblBorders>' +
      '<w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid>' + widths.map(function (w) { return '<w:gridCol w:w="' + w + '"/>'; }).join('') + '</w:tblGrid>' +
      '<w:tr><w:trPr><w:tblHeader/></w:trPr>' + t.columns.map(function (c, i) { return tc(c.label, i, true); }).join('') + '</w:tr>';
    if (rows) {
      out += rows.map(function (r) {
        return '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + t.columns.map(function (c, i) { return tc(r[i], i, false); }).join('') + '</w:tr>';
      }).join('');
    } else {
      out += '<w:tr><w:tc><w:tcPr><w:tcW w:w="' + CONTENT_W + '" w:type="dxa"/><w:gridSpan w:val="' + t.columns.length + '"/></w:tcPr>' +
        para(run(empty || '記録はありません', { size: 18, color: '666666' }), { after: 0 }) + '</w:tc></w:tr>';
    }
    return out + '</w:tbl>' + para('', { after: 120 });  // 表の後には必ず段落を置く(Word の仕様)
  }
  function toDocx(report) {
    var body = para(run(report.title, { bold: true, size: 32, color: '146B37' }), { after: 120 }) +
      report.meta.map(function (m) { return para(run(m[0] + ':', { bold: true, size: 18 }) + run(m[1], { size: 18 }), { after: 0 }); }).join('') +
      (report.notice ? para(run(report.notice, { size: 16, color: '7A4A00' }), { before: 80, after: 0 }) : '') +
      report.sections.map(function (sec) {
        return para(run(sec.heading, { bold: true, size: 24, color: '146B37' }), { before: 280, after: 100, keepNext: true }) +
          docxTable(asTable(sec), sec.empty);
      }).join('');

    var doc = XML_HEAD +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="' + OFFICE_REL + '"><w:body>' + body +
      '<w:sectPr><w:pgSz w:w="' + PAGE_W + '" w:h="' + PAGE_H + '"/>' +
      '<w:pgMar w:top="' + MARGIN + '" w:right="' + MARGIN + '" w:bottom="' + MARGIN + '" w:left="' + MARGIN + '" w:header="567" w:footer="567" w:gutter="0"/>' +
      '</w:sectPr></w:body></w:document>';

    return zip([
      { name: '[Content_Types].xml', data: XML_HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>' },
      { name: '_rels/.rels', data: XML_HEAD + '<Relationships xmlns="' + REL_NS + '">' +
        '<Relationship Id="rId1" Type="' + OFFICE_REL + '/officeDocument" Target="word/document.xml"/></Relationships>' },
      { name: 'word/document.xml', data: doc }
    ]);
  }

  /* ---------- テキスト(.txt) ---------- */
  function toText(report) {
    var L = [];
    var line = function (s) { L.push(s == null ? '' : s); };
    var flat = function (v) { return String(v == null ? '' : v).replace(/\r?\n/g, ' / '); };
    line('■ ' + report.title);
    report.meta.forEach(function (m) { line(m[0] + ':' + m[1]); });
    if (report.notice) line(report.notice);
    report.sections.forEach(function (sec) {
      line('');
      line('━━━━━━━━━━━━━━━━━━━━');
      line('【' + sec.heading + '】');
      if (sec.type === 'kv') {
        sec.rows.forEach(function (r) { line(r[0] + ':' + flat(r[1])); });
      } else if (!sec.rows.length) {
        line(sec.empty || '記録はありません');
      } else {
        sec.rows.forEach(function (r) {
          line('・' + sec.columns.map(function (c, i) { return c.label + ' ' + flat(r[i]); }).join(' | '));
        });
      }
    });
    return '﻿' + L.join('\r\n') + '\r\n';
  }

  /* ---------- 印刷用HTML ---------- */
  function toHtml(report) {
    return '<article class="pr-doc">' +
      '<header class="pr-head"><p class="pr-org">株式会社LAGOM 介護記録・服薬管理</p>' +
        '<h1>' + esc(report.title) + '</h1>' +
        '<dl class="pr-meta">' + report.meta.map(function (m) { return '<div><dt>' + esc(m[0]) + '</dt><dd>' + esc(m[1]) + '</dd></div>'; }).join('') + '</dl>' +
        (report.notice ? '<p class="pr-notice">' + esc(report.notice) + '</p>' : '') +
      '</header>' +
      report.sections.map(function (sec) {
        var t = asTable(sec);
        var head = sec.type === 'kv' ? '' :
          '<thead><tr>' + t.columns.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead>';
        var rows = t.rows.length
          ? t.rows.map(function (r) {
              return '<tr>' + t.columns.map(function (c, i) {
                return (sec.type === 'kv' && i === 0 ? '<th scope="row">' : '<td>') + esc(r[i]) + (sec.type === 'kv' && i === 0 ? '</th>' : '</td>');
              }).join('') + '</tr>';
            }).join('')
          : '<tr><td colspan="' + t.columns.length + '" class="pr-empty">' + esc(sec.empty || '記録はありません') + '</td></tr>';
        return '<section class="pr-sec"><h2>' + esc(sec.heading) + '</h2>' +
          '<table class="pr-table' + (sec.type === 'kv' ? ' pr-kv' : '') + '">' + head + '<tbody>' + rows + '</tbody></table></section>';
      }).join('') +
      '<footer class="pr-foot">' + esc(report.meta.map(function (m) { return m[0] + ':' + m[1]; }).join(' ・ ')) + '</footer>' +
    '</article>';
  }

  function print(report) {
    var el = document.getElementById('sa-print');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sa-print';
      document.body.appendChild(el);
    }
    el.innerHTML = toHtml(report);
    document.body.classList.add('sa-printing');
    var done = function () {
      document.body.classList.remove('sa-printing');
      el.innerHTML = '';
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
  }

  function download(data, filename, mime) {
    var blob = new Blob([data], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  global.LagomExport = {
    toXlsx: toXlsx, toDocx: toDocx, toText: toText, toHtml: toHtml,
    print: print, download: download,
    MIME: {
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      txt: 'text/plain;charset=utf-8',
      json: 'application/json;charset=utf-8'
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);

'use strict';
/*
 * Minimal PDF writer for the transactions export. No dependencies.
 * Uses the built-in Helvetica fonts (WinAnsi), so text is limited to Latin-1;
 * anything else is replaced with "?".
 */

// Helvetica glyph widths (1/1000 em) for ASCII 32..126.
const HW = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
// Printed text per language ("en" default, "id" Indonesian). Transaction types are stored in English and mapped here.
const TEXT = {
  en: {
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    cols: ['Date', 'Card', 'Description', 'Labels', 'Category', 'Type', 'Amount'],
    transactions: 'Transactions', selected: (n) => `${n} selected`, continued: 'Transactions (continued)',
    summary: 'Summary of selected transactions', purchases: 'Purchases', fees: 'Fees and interest', refunds: 'Refunds', payments: 'Payments',
    net: 'Net change in balance', page: (i, n) => `Page ${i} of ${n}`, generated: (d) => `Generated ${d}`,
    types: {},
  },
  id: {
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
    cols: ['Tanggal', 'Kartu', 'Keterangan', 'Label', 'Kategori', 'Jenis', 'Jumlah'],
    transactions: 'Transaksi', selected: (n) => `${n} dipilih`, continued: 'Transaksi (lanjutan)',
    summary: 'Ringkasan transaksi terpilih', purchases: 'Pembelian', fees: 'Biaya dan bunga', refunds: 'Refund', payments: 'Pembayaran',
    net: 'Perubahan bersih saldo', page: (i, n) => `Halaman ${i} dari ${n}`, generated: (d) => `Dibuat ${d}`,
    types: { Purchase: 'Pembelian', Payment: 'Pembayaran', Refund: 'Refund', 'Fee/Interest': 'Biaya/Bunga' },
  },
};
const NAVY = '0B1F3A', GOLD = 'C9A227', GRAY = '5B6679', INK = '1A2233', ZEBRA = 'F1F3F7', RULE = 'DCE1EA', GOOD = '1E7B4F', BAD = 'B3261E';

function clean(s) {
  let out = '';
  for (const ch of String(s == null ? '' : s)) {
    const c = ch.codePointAt(0);
    if (c === 0x2212 || c === 0x2013 || c === 0x2014 || c === 0x2010 || c === 0x2022) out += '-';
    else if (c === 0x2018 || c === 0x2019) out += "'";
    else if (c === 0x201c || c === 0x201d) out += '"';
    else if (c === 0x2026) out += '...';
    else if (c < 32) out += ' ';
    else if ((c > 126 && c < 160) || c > 255) out += '?';
    else out += ch;
  }
  return out;
}
const esc = (s) => s.replace(/[\\()]/g, (m) => '\\' + m);
function tw(s, size) {
  let w = 0;
  for (const ch of s) { const c = ch.charCodeAt(0); w += c >= 32 && c <= 126 ? HW[c - 32] : 556; }
  return (w * size) / 1000;
}
function fit(s, size, maxW) {
  s = clean(s);
  if (tw(s, size) <= maxW) return s;
  while (s.length > 1 && tw(s + '...', size) > maxW) s = s.slice(0, -1);
  return s + '...';
}
const idr = (n) => (n < 0 ? '-' : '') + 'Rp ' + String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const fdate = (s, months) => { const [y, m, d] = s.split('-'); return `${Number(d)} ${months[Number(m) - 1]} ${y}`; };
const rgb = (hex) => { const n = parseInt(String(hex).replace('#', ''), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => (v / 255).toFixed(3)).join(' '); };
const f2 = (n) => Number(n).toFixed(2);

class Page {
  constructor() { this.ops = []; }
  rect(x, y, w, h, hex) { this.ops.push(`${rgb(hex)} rg ${f2(x)} ${f2(y)} ${f2(w)} ${f2(h)} re f`); }
  line(x1, y1, x2, y2, hex, wd = 0.5) { this.ops.push(`${wd} w ${rgb(hex)} RG ${f2(x1)} ${f2(y1)} m ${f2(x2)} ${f2(y2)} l S`); }
  text(s, x, y, size, hex, bold = false) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(hex)} rg ${f2(x)} ${f2(y)} Td (${esc(clean(s))}) Tj ET`);
  }
  textR(s, xr, y, size, hex, bold = false) {
    this.text(s, xr - tw(clean(s), size) * (bold ? 1.06 : 1), y, size, hex, bold);
  }
}

function assemble(pages, title) {
  const n = pages.length;
  const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let pos = parts[0].length;
  const offsets = [];
  const add = (num, body) => {
    offsets[num] = pos;
    const b = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1');
    const head = Buffer.from(`${num} 0 obj\n`, 'latin1'), tail = Buffer.from('\nendobj\n', 'latin1');
    parts.push(head, b, tail);
    pos += head.length + b.length + tail.length;
  };
  add(1, '<< /Type /Catalog /Pages 2 0 R >>');
  add(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${7 + 2 * i} 0 R`).join(' ')}] /Count ${n} >>`);
  add(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  add(5, `<< /Title (${esc(clean(title))}) /Producer (Kartu Kredit Tracker) >>`);
  pages.forEach((pg, i) => {
    const content = Buffer.from(pg.ops.join('\n'), 'latin1');
    add(6 + 2 * i, Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'latin1'), content, Buffer.from('\nendstream', 'latin1')]));
    add(7 + 2 * i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + 2 * i} 0 R >>`);
  });
  const total = 5 + 2 * n;
  let xref = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= total; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${pos}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

/**
 * rows: [{ date:'YYYY-MM-DD', card, desc, cat, type, amount, labels:[{name,color}] }], already in the order to print.
 */
function transactionsPdf({ username, generated, rows, lang }) {
  const T = TEXT[lang] || TEXT.en;
  const PW = 842, PH = 595, M = 40, BOTTOM = 52, RH = 20, HH = 22;
  const cols = [64, 104, 204, 146, 78, 68, 90].map((w, i) => [T.cols[i], w]);
  const xs = []; let x = M;
  cols.forEach((c) => { xs.push(x); x += c[1]; });
  const right = x;
  const pages = [];
  let pg, y;

  const newPage = (first, withHeader) => {
    pg = new Page(); pages.push(pg);
    if (first) {
      pg.text('Kartu Kredit Tracker', M, PH - 46, 17, NAVY, true);
      pg.rect(M, PH - 54, right - M, 1.5, GOLD);
      pg.text([T.transactions, T.selected(rows.length), username, generated].filter(Boolean).join('  |  '), M, PH - 72, 9, GRAY);
      y = PH - 90;
    } else {
      pg.text('Kartu Kredit Tracker - ' + T.continued, M, PH - 38, 9, GRAY);
      y = PH - 54;
    }
    if (withHeader) {
      pg.rect(M, y - HH, right - M, HH, NAVY);
      cols.forEach((c, i) => {
        if (i === cols.length - 1) pg.textR(c[0], xs[i] + c[1] - 6, y - 14.5, 8, 'FFFFFF', true);
        else pg.text(c[0], xs[i] + 6, y - 14.5, 8, 'FFFFFF', true);
      });
      y -= HH;
    }
  };

  newPage(true, true);
  const sums = { Purchase: 0, 'Fee/Interest': 0, Refund: 0, Payment: 0 };
  rows.forEach((r, i) => {
    if (y - RH < BOTTOM) newPage(false, true);
    if (i % 2) pg.rect(M, y - RH, right - M, RH, ZEBRA);
    const ty = y - 13.5;
    const credit = r.type === 'Payment' || r.type === 'Refund';
    sums[r.type] = (sums[r.type] || 0) + r.amount;
    pg.text(fdate(r.date, T.months), xs[0] + 6, ty, 8.5, INK);
    pg.text(fit(r.card, 8.5, cols[1][1] - 12), xs[1] + 6, ty, 8.5, INK);
    pg.text(fit(r.desc, 8.5, cols[2][1] - 12), xs[2] + 6, ty, 8.5, INK);
    const labels = (r.labels || []).slice(0, 3);
    let cx = xs[3] + 6;
    const maxw = (cols[3][1] - 12 - Math.max(labels.length - 1, 0) * 3) / Math.max(labels.length, 1);
    labels.forEach((l) => {
      const nm = fit(l.name, 7, maxw - 8), w = tw(nm, 7) + 8;
      pg.rect(cx, y - RH + 4.5, w, 11, l.color);
      pg.text(nm, cx + 4, y - RH + 7.7, 7, 'FFFFFF');
      cx += w + 3;
    });
    pg.text(fit(r.cat, 8.5, cols[4][1] - 12), xs[4] + 6, ty, 8.5, INK);
    pg.text(T.types[r.type] || r.type, xs[5] + 6, ty, 8.5, credit ? GOOD : r.type === 'Fee/Interest' ? BAD : INK, credit || r.type === 'Fee/Interest');
    pg.textR(idr(credit ? -r.amount : r.amount), right - 6, ty, 8.5, INK);
    pg.line(M, y - RH, right, y - RH, RULE, 0.4);
    y -= RH;
  });

  // Summary
  if (y - 118 < BOTTOM) newPage(false, false);
  const lx = right - 250;
  y -= 26;
  pg.text(T.summary, lx, y, 9, NAVY, true);
  pg.line(lx, y - 5, right, y - 5, GOLD, 1);
  const lines = [[T.purchases, sums.Purchase], [T.fees, sums['Fee/Interest']], [T.refunds, -sums.Refund], [T.payments, -sums.Payment]];
  y -= 20;
  lines.forEach(([l, v]) => { pg.text(l, lx, y, 9, INK); pg.textR(idr(v), right, y, 9, INK); y -= 15; });
  const net = sums.Purchase + sums['Fee/Interest'] - sums.Refund - sums.Payment;
  pg.line(lx, y + 9, right, y + 9, RULE, 0.6);
  y -= 3;
  pg.text(T.net, lx, y, 9.5, NAVY, true);
  pg.textR(idr(net), right, y, 9.5, NAVY, true);

  pages.forEach((p, i) => {
    p.text('Kartu Kredit Tracker', M, 28, 8, GRAY);
    p.textR(T.page(i + 1, pages.length), right, 28, 8, GRAY);
  });
  return assemble(pages, T.transactions + ' - Kartu Kredit Tracker');
}

module.exports = { transactionsPdf, pdfText: (lang) => TEXT[lang] || TEXT.en };

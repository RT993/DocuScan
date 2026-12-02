// PDF assembly with jsPDF. Searchable PDFs carry an invisible text layer.

// Standard PDF fonts are WinAnsi: keep Latin-1 plus the common extras
// (euro, curly quotes, dashes); replace anything else.
const WIN_EXTRA = new Set([0x20AC, 0x2018, 0x2019, 0x201C, 0x201D, 0x2013, 0x2014, 0x2026, 0x2022]);
export function winAnsi(s) {
  return [...s].map(ch => {
    const c = ch.codePointAt(0);
    return c < 256 || WIN_EXTRA.has(c) ? ch : '?';
  }).join('');
}

/**
 * pages: [{blob, mime:'image/jpeg'|'image/png', width, height, ocr?:{lines}}]
 * Returns a PDF Blob. Page size in points = pixels * 72 / dpi.
 */
export async function buildPdf(pages, dpi, password) {
  const { jsPDF } = window.jspdf;
  const pt = 72 / dpi;
  let doc = null;
  for (const p of pages) {
    const w = p.width * pt, h = p.height * pt;
    const orient = w > h ? 'l' : 'p';
    if (!doc) {
      const opts = { unit: 'pt', format: [w, h], orientation: orient, compress: true };
      if (password) opts.encryption = { userPassword: password, ownerPassword: password, userPermissions: ['print', 'copy'] };
      doc = new jsPDF(opts);
    } else doc.addPage([w, h], orient);
    const bytes = new Uint8Array(await p.blob.arrayBuffer());
    doc.addImage(bytes, p.mime === 'image/png' ? 'PNG' : 'JPEG', 0, 0, w, h, undefined, 'FAST');
    if (p.ocr) {
      doc.setFont('helvetica', 'normal');
      for (const l of p.ocr.lines) {
        const text = winAnsi(l.text);
        const size = Math.max(4, (l.y1 - l.y0) * pt * 0.85);
        doc.setFontSize(size);
        doc.text(text, l.x0 * pt, l.y1 * pt - (l.y1 - l.y0) * pt * 0.2, { renderingMode: 'invisible' });
      }
    }
  }
  return doc.output('blob');
}

/** Duplex without a duplex scanner: fronts, then backs of the flipped stack. */
export function interleaveDuplex(fronts, backs, backsReversed = true) {
  if (fronts.length !== backs.length) {
    throw new Error(`Front/back counts differ (${fronts.length} vs ${backs.length}); a page is missing.`);
  }
  const b = backsReversed ? [...backs].reverse() : backs;
  return fronts.flatMap((f, i) => [f, b[i]]);
}

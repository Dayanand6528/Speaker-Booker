// Pure Node.js zero-dependency PDF 1.4 generator for Quotations & Official Documents.
// Produces a valid, printable PDF binary with exact byte offsets and xref table.

function escapePdfText(str) {
  return String(str ?? '')
    .replace(/[^\x20-\x7E]/g, (ch) => {
      if (ch === '\u20B9') return 'INR ';
      if (ch === '\u2013' || ch === '\u2014') return '-';
      if (ch === '\u2018' || ch === '\u2019') return "'";
      if (ch === '\u201C' || ch === '\u201D') return '"';
      if (ch === '\u2022') return '*';
      return ' ';
    })
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text, maxChars = 76) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let current = '';
  for (const word of words) {
    if ((current ? `${current} ${word}` : word).length <= maxChars) {
      current = current ? `${current} ${word}` : word;
    } else {
      if (current) lines.push(current);
      current = word.length > maxChars ? word.slice(0, maxChars) : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function formatInrPlain(amount) {
  const num = Number(amount || 0);
  try {
    return `INR ${num.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  } catch {
    return `INR ${num.toFixed(2)}`;
  }
}

export function generateQuotationPdfBuffer({ quotation, customer, speaker, organization = {} }) {
  const pageW = 595.28; // A4 portrait width (pt)
  const pageH = 841.89; // A4 portrait height (pt)
  const marginL = 48;
  const contentW = pageW - marginL * 2;
  const cmds = [];

  const rect = (x, y, w, h, fillRgb) => {
    cmds.push(`q ${fillRgb} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
  };
  const line = (x1, y1, x2, y2, strokeRgb = '0.82 0.80 0.75', width = 0.75) => {
    cmds.push(`q ${strokeRgb} RG ${width} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S Q`);
  };
  const text = (str, x, y, { font = 'F1', size = 10, color = '0.12 0.12 0.15' } = {}) => {
    cmds.push(`BT ${color} rg /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText(str)}) Tj ET`);
  };

  // Top Header Band
  rect(0, pageH - 102, pageW, 102, '0.09 0.11 0.16');
  rect(0, pageH - 106, pageW, 4, '0.84 0.68 0.12');
  text(organization.organizationName || 'BookMyVakta', marginL, pageH - 48, { font: 'F2', size: 22, color: '1 1 1' });
  text('OFFICIAL SPEAKER QUOTATION', marginL, pageH - 70, { font: 'F1', size: 9.5, color: '0.94 0.84 0.42' });
  text(`Quotation #: ${quotation.quotationNumber}`, pageW - 220, pageH - 48, { font: 'F2', size: 11, color: '1 1 1' });
  text(`Status: ${String(quotation.status || 'Draft').toUpperCase()}`, pageW - 220, pageH - 66, { font: 'F1', size: 9, color: '0.82 0.84 0.90' });
  if (quotation.validityDate) {
    text(`Valid Until: ${quotation.validityDate}`, pageW - 220, pageH - 82, { font: 'F1', size: 9, color: '0.82 0.84 0.90' });
  }

  let y = pageH - 138;

  // Prepared For & Event Summary Two-Column Block
  text('PREPARED FOR', marginL, y, { font: 'F2', size: 8.5, color: '0.45 0.42 0.36' });
  text('EVENT & SPEAKER DETAILS', marginL + 260, y, { font: 'F2', size: 8.5, color: '0.45 0.42 0.36' });
  y -= 16;
  text(customer?.fullName || quotation.customerName || 'Valued Client', marginL, y, { font: 'F2', size: 11 });
  text(`Speaker: ${speaker?.displayName || quotation.speakerName || 'TBD'}`, marginL + 260, y, { font: 'F2', size: 11 });
  y -= 14;
  text(customer?.organization || customer?.companyName || '', marginL, y, { size: 9.5, color: '0.32 0.32 0.36' });
  text(`Event: ${quotation.eventName || ''}`, marginL + 260, y, { size: 9.5, color: '0.32 0.32 0.36' });
  y -= 14;
  text(customer?.email || '', marginL, y, { size: 9.5, color: '0.32 0.32 0.36' });
  text(`Date: ${quotation.eventDate || 'TBD'} (${quotation.eventMode || 'offline'})`, marginL + 260, y, { size: 9.5, color: '0.32 0.32 0.36' });
  y -= 14;
  text(customer?.phone || '', marginL, y, { size: 9.5, color: '0.32 0.32 0.36' });
  text(`Location: ${quotation.eventLocation || 'India'}`, marginL + 260, y, { size: 9.5, color: '0.32 0.32 0.36' });

  y -= 28;
  line(marginL, y, pageW - marginL, y, '0.15 0.16 0.22', 1.1);
  y -= 22;

  // Commercial Breakdown Table Header
  rect(marginL, y - 6, contentW, 22, '0.96 0.94 0.85');
  text('DESCRIPTION', marginL + 10, y + 1, { font: 'F2', size: 9, color: '0.28 0.25 0.12' });
  text('AMOUNT (INR)', pageW - marginL - 90, y + 1, { font: 'F2', size: 9, color: '0.28 0.25 0.12' });
  y -= 28;

  const rows = [
    ['Speaker Engagement Fee', Number(quotation.speakerFee || 0)],
    ['Travel Charges', Number(quotation.travelCharges || 0)],
    ['Accommodation Charges', Number(quotation.accommodationCharges || 0)],
    ['Other / Additional Charges', Number(quotation.otherCharges || 0)],
  ];
  if (Array.isArray(quotation.items) && quotation.items.length > 0) {
    rows.length = 0;
    for (const item of quotation.items) {
      rows.push([item.label || 'Line Item', Number(item.amount || 0)]);
    }
  }

  for (const [label, amt] of rows) {
    text(label, marginL + 10, y, { size: 10 });
    text(formatInrPlain(amt), pageW - marginL - 120, y, { font: 'F1', size: 10 });
    y -= 10;
    line(marginL, y, pageW - marginL, y, '0.88 0.86 0.82', 0.5);
    y -= 16;
  }

  const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
  const subtotal = round2(
    Number(quotation.speakerFee || 0)
    + Number(quotation.travelCharges || 0)
    + Number(quotation.accommodationCharges || 0)
    + Number(quotation.otherCharges || 0)
  );
  const taxPct = Number(quotation.taxPercent ?? 18);
  const taxAmt = quotation.taxAmount !== undefined && quotation.taxAmount !== null
    ? round2(quotation.taxAmount)
    : round2(subtotal * (taxPct / 100));
  const finalAmt = quotation.finalAmount !== undefined && quotation.finalAmount !== null
    ? round2(quotation.finalAmount)
    : round2(subtotal + taxAmt);

  y -= 4;
  text('Subtotal', marginL + 290, y, { font: 'F1', size: 10, color: '0.35 0.35 0.40' });
  text(formatInrPlain(subtotal), pageW - marginL - 120, y, { font: 'F1', size: 10 });
  y -= 18;
  text(`Applicable Tax (${taxPct}%)`, marginL + 290, y, { font: 'F1', size: 10, color: '0.35 0.35 0.40' });
  text(formatInrPlain(taxAmt), pageW - marginL - 120, y, { font: 'F1', size: 10 });
  y -= 12;

  rect(marginL + 275, y - 24, contentW - 275, 28, '0.09 0.11 0.16');
  text('FINAL TOTAL', marginL + 288, y - 13, { font: 'F2', size: 10.5, color: '0.94 0.84 0.42' });
  text(formatInrPlain(finalAmt), pageW - marginL - 120, y - 13, { font: 'F2', size: 11, color: '1 1 1' });
  y -= 48;

  // Terms & Additional Instructions
  if (quotation.terms) {
    text('TERMS & CONDITIONS', marginL, y, { font: 'F2', size: 9, color: '0.42 0.39 0.33' });
    y -= 15;
    for (const ln of wrapText(quotation.terms, 88).slice(0, 12)) {
      if (y < 95) break;
      text(ln, marginL, y, { size: 9, color: '0.26 0.26 0.30' });
      y -= 13;
    }
    y -= 8;
  }

  if (quotation.additionalInstructions && y > 110) {
    text('ADDITIONAL INSTRUCTIONS', marginL, y, { font: 'F2', size: 9, color: '0.42 0.39 0.33' });
    y -= 15;
    for (const ln of wrapText(quotation.additionalInstructions, 88).slice(0, 6)) {
      if (y < 85) break;
      text(ln, marginL, y, { size: 9, color: '0.26 0.26 0.30' });
      y -= 13;
    }
  }

  // Footer
  line(marginL, 62, pageW - marginL, 62, '0.82 0.80 0.75', 0.6);
  const supportLine = [
    organization.organizationName || 'Speaker Booker',
    organization.customerCareEmail ? `Email: ${organization.customerCareEmail}` : '',
    organization.customerCarePhone ? `Phone: ${organization.customerCarePhone}` : '',
  ].filter(Boolean).join('  |  ');
  text(supportLine, marginL, 46, { size: 8.5, color: '0.42 0.42 0.46' });
  text('This quotation is confidential and valid only for the recipient until the stated validity date.', marginL, 33, { size: 8, color: '0.52 0.52 0.56' });

  const streamContent = cmds.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >> endobj`,
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj',
    `6 0 obj << /Length ${Buffer.byteLength(streamContent, 'utf8')} >> stream\n${streamContent}\nendstream endobj`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

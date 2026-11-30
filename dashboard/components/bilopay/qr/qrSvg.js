import qrcode from 'qrcode-generator';

// Scan-to-pay QR as an SVG string, with the BiloPay mark in the centre.
// Error correction H (30%) leaves room for the mark; modules under it are
// cleared so the mark sits on white. Built only from our own data.
// Bolt outline on a 24-unit grid (same shape as the sidebar mark).
const BOLT = [[13, 2], [4, 14], [11, 14], [10, 22], [19, 10], [12, 10]];

export function qrSvg(text, { size = 320, fg = '#0F3D2E', mark = true, title = 'Scan to pay' } = {}) {
  const qr = qrcode(0, 'H');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 4;                         // quiet zone (modules)
  const total = n + q * 2;
  const markMods = mark ? Math.ceil(n * 0.22) | 1 : 0; // odd, ~22% of the width
  const lo = Math.floor((n - markMods) / 2), hi = lo + markMods;
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mark && r >= lo - 1 && r <= hi && c >= lo - 1 && c <= hi) continue;
      if (qr.isDark(r, c)) path += `M${c + q} ${r + q}h1v1h-1z`;
    }
  }
  let center = '';
  if (mark) {
    const x = lo + q, s = markMods;
    const k = (s * 0.72) / 24;           // bolt fills ~72% of the badge
    const off = x + s * 0.14;
    const pts = BOLT.map(([px, py]) => `${(off + px * k).toFixed(3)},${(off + py * k).toFixed(3)}`).join(' ');
    center = `<rect x="${x}" y="${x}" width="${s}" height="${s}" rx="${s * 0.22}" fill="#C8F169"/>`
      + `<polygon points="${pts}" fill="${fg}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="${title}"><title>${title}</title><rect width="100%" height="100%" fill="#ffffff"/><path d="${path}" fill="${fg}"/>${center}</svg>`;
}

// PNG (as a Blob) from the SVG, for downloading.
export function svgToPng(svg, px = 1024) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = px; canvas.height = px;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, px, px);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Couldn’t create the image'))), 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Couldn’t create the image')); };
    img.src = url;
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A clean, printable "Scan to pay" sheet in a new window.
export function printQrSheet({ svg, businessName, payLabel, url }) {
  const w = window.open('', '_blank', 'noopener=no,width=720,height=900');
  if (!w) throw new Error('Allow pop-ups for this site to print the QR code');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Scan to pay · ${esc(businessName)}</title>
<style>@page{size:A4;margin:18mm}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14231C;text-align:center}
.wrap{padding:24px}.biz{font-size:34px;font-weight:800;margin:8px 0 4px}.scan{font-size:22px;font-weight:700;color:#0F3D2E;margin:0 0 28px}
.qr{width:120mm;height:120mm;margin:0 auto}.qr svg{width:100%;height:100%}.pay{font-size:18px;margin:28px 0 6px}.url{font-family:ui-monospace,monospace;font-size:12px;color:#4A5A52;word-break:break-all}
.foot{margin-top:28px;font-size:12px;color:#4A5A52}</style></head><body><div class="wrap">
<div class="biz">${esc(businessName)}</div><p class="scan">Scan to pay with M-Pesa</p><div class="qr">${svg}</div>
${payLabel ? `<p class="pay">${esc(payLabel)}</p>` : ''}<p class="url">${esc(url)}</p><p class="foot">Secured by <strong>BiloPay</strong></p>
</div><script>window.onload=function(){window.focus();window.print();}</script></body></html>`);
  w.document.close();
}

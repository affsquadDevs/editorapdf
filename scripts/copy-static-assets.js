/**
 * Copies runtime assets out of node_modules into public/ so the app never has to
 * fetch them from a third-party CDN (the PDFs are processed locally; the code that
 * processes them should be served locally too):
 *
 *   public/pdfjs/pdf.worker.min.js   pdf.js worker (must match the installed pdfjs-dist)
 *   public/pdfjs/cmaps/              predefined CMaps (CJK text rendering/extraction)
 *   public/pdfjs/standard_fonts/     metrics/glyphs for the 14 standard fonts
 *   public/fonts/DejaVuSans*.ttf     Unicode font embedded when text is not WinAnsi
 *
 * Runs automatically before `dev`, `build` and `test` (see package.json).
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const pub = (...p) => path.join(root, 'public', ...p);

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

copyFile(nm('pdfjs-dist', 'build', 'pdf.worker.min.js'), pub('pdfjs', 'pdf.worker.min.js'));
copyDir(nm('pdfjs-dist', 'cmaps'), pub('pdfjs', 'cmaps'));
copyDir(nm('pdfjs-dist', 'standard_fonts'), pub('pdfjs', 'standard_fonts'));

for (const name of ['DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'DejaVuSans-Oblique.ttf', 'DejaVuSans-BoldOblique.ttf']) {
  copyFile(nm('dejavu-fonts-ttf', 'ttf', name), pub('fonts', name));
}
copyFile(nm('dejavu-fonts-ttf', 'LICENSE'), pub('fonts', 'DejaVu-LICENSE.txt'));

console.log('copy-static-assets: pdf.js worker/cmaps/standard fonts and DejaVu fonts copied to public/');

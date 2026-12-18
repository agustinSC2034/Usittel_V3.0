// Render shared navigation/footer at build time; no client fetch or PHP routing required.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const pages = [
  { file: 'index.html', base: '', active: 'Home' },
  { file: 'pages/contacto/index.html', base: '../../', active: 'Contáctanos' },
  { file: 'pages/empresas/index.html', base: '../../', active: 'Empresas' },
  { file: 'pages/internet/index.html', base: '../../', active: 'Internet' },
  { file: 'pages/tv/index.html', base: '../../', active: 'TV' },
  { file: 'pages/mesh/index.html', base: '../../', active: 'WiFi Mesh' },
  { file: 'pages/centro_de_ayuda/index.html', base: '../../', active: 'Centro de ayuda' },
  { file: 'pages/nosotros/index.html', base: '../../', active: 'Nosotros' },
  { file: 'pages/alcances/index.html', base: '../../', active: '' },
  { file: 'pages/baja/index.html', base: '../../', active: '' },
  { file: 'pages/terminos_y_condiciones/index.html', base: '../../', active: '' },
  { file: 'datos-personales/index.html', base: '../', active: '' },
  ...['pages/index.html', 'assets/index.html', 'assets/icons/index.html', 'assets/img/index.html', 'assets/pdf/index.html', 'js/index.html'].map(file => ({ file, base: '/', active: '', notFound: true })),
  { file: 'internet-fibra-optica-tandil/index.html', assetOnly: true },
  ...['android', 'amazon', 'apple', 'celulares'].map(device => ({
    file: `pages/instructivos/Instructivo_${device}.html`, base: '../../', active: 'Centro de ayuda',
  })),
];
// Only URLs for static public JS/CSS are versioned. Absolute external URLs,
// non-asset links and all routes outside this manifest are left untouched.
const fingerprints = new Map();
function versionAsset(url, pageFile) {
  const parts = /^([^?#]+)(?:\?([^#]*))?(#.*)?$/.exec(url);
  if (!parts || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return url;
  const [, pathname, query, fragment = ''] = parts;
  if (!/\.(?:css|js)$/i.test(pathname)) return url;
  const asset = pathname.startsWith('/')
    ? path.resolve(root, '.' + pathname)
    : path.resolve(root, path.dirname(pageFile), pathname);
  const relative = path.relative(root, asset).split(path.sep).join('/');
  if (!/^(?:js\/|assets\/(?:css|js)\/)/.test(relative)) return url;
  if (!fingerprints.has(asset)) {
    const actual = fs.realpathSync(asset);
    if (actual !== asset) throw new Error('Unexpected symlink for public asset: ' + relative);
    fingerprints.set(asset, createHash('sha256').update(fs.readFileSync(asset)).digest('hex').slice(0, 12));
  }
  const previous = (query ?? '').split(/&(?:amp;)?/i).filter(value => value && !/^v=/.test(value));
  return pathname + '?' + [...previous, 'v=' + fingerprints.get(asset)].join('&amp;') + fragment;
}
function versionPublicAssets(html, pageFile) {
  return html.replace(/<(script|link)\b[^>]*>/gi, (tag, element) => {
    const attribute = element.toLowerCase() === 'script' ? 'src' : 'href';
    return tag.replace(new RegExp('(\\s' + attribute + '\\s*=\\s*)(["\\\'])([^"\\\']+)\\2', 'i'),
      (_, prefix, quote, url) => prefix + quote + versionAsset(url, pageFile) + quote);
  });
}

let stale = false;
for (const page of pages) {
  const filename = path.join(root, page.file);
  const original = fs.readFileSync(filename, 'utf8');
  // Earlier builds placed this managed widget after </footer>, outside the
  // replaceable shell. Remove every managed copy before rendering the footer so
  // repeated builds remain idempotent and never mount more than one chat.
  let output = page.assetOnly ? original : original
    .replace(/\s*<!-- CENTRAL_CHAT_START -->[\s\S]*?<!-- CENTRAL_CHAT_END -->/g, '')
    .replace(/\s*<script src="https:\/\/web\.central\.chat\/widget\/core\.js"><\/script>\s*<central-chat\b[^>]*><\/central-chat>/g, '')
    // Remove both copies left by the earlier WhatsApp rollout before adding the shared footer.
    .replace(/\s*<!-- WhatsApp público temporal: Central queda integrado pero oculto hasta producción\. -->\s*<a class="site-whatsapp-launcher"[\s\S]*?<\/a>/g, '');
  if (page.notFound) {
    const content = fs.readFileSync(path.join(root, 'includes/public/not-found.html'), 'utf8').trim();
    output = output.replace(/<main\b[\s\S]*?<\/main>/, () => `<main id="main-content">\n${content}\n</main>`);
  }
  for (const part of page.assetOnly ? [] : ['header', 'footer']) {
    let template = fs.readFileSync(path.join(root, 'includes/public', part + '.html'), 'utf8').trim().replaceAll('{{base}}', page.base);
    if (part === 'header') {
      const label = page.active.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      template = template.replace(new RegExp('<a\\b([^>]*?)>' + label + '</a>', 'g'), (_, attributes) => {
        const activeAttributes = /\bclass="/.test(attributes)
          ? attributes.replace(/class="([^"]*)"/, 'class="$1 active"')
          : attributes + ' class="active"';
        const current = page.file.startsWith('pages/instructivos/') ? 'location' : 'page';
        return `<a${activeAttributes} aria-current="${current}">${page.active}</a>`;
      });
      if (['Internet', 'TV', 'WiFi Mesh'].includes(page.active)) {
        template = template.replace('>Productos ▾</a>', ' class="active">Productos ▾</a>');
      }
    }
    output = output.replace(new RegExp('<' + part + '\\b[\\s\\S]*?</' + part + '>'), () => template);
  }
  output = versionPublicAssets(output, page.file);
  if (output !== original) {
    if (process.argv.includes('--check')) { stale = true; console.error('Shared shell needs rebuilding:', page.file); }
    else fs.writeFileSync(filename, output);
  }
}
if (stale) process.exitCode = 1;

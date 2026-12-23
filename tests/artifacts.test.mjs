import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import yaml from 'js-yaml';
import sharp from 'sharp';
const config = yaml.load(await readFile('src/config.yaml', 'utf8'));
const origin = config.site.site;
const html = await readFile('dist/index.html', 'utf8');
const document = parse(html);
const nodes = [];
function walk(node) {
  if (node.tagName) nodes.push(node);
  for (const child of node.childNodes ?? []) walk(child);
}
walk(document);
const attrs = (node) => Object.fromEntries((node.attrs ?? []).map((a) => [a.name, a.value]));
const find = (tag, name, value) => nodes.find((n) => n.tagName === tag && attrs(n)[name] === value);
const meta = (name) => attrs(find('meta', 'name', name) ?? find('meta', 'property', name) ?? {}).content;
const text = (node) => (node?.childNodes ?? []).map((n) => n.value ?? text(n)).join('');
const manifest = JSON.parse(await readFile('qa/build-manifest.json', 'utf8'));

test('Generated homepage has complete, consistent, indexable metadata', () => {
  assert.equal(attrs(nodes.find((n) => n.tagName === 'html')).lang, 'en');
  assert.ok(meta('viewport').includes('width=device-width'));
  assert.equal(text(nodes.find((n) => n.tagName === 'title')), config.metadata.title.default);
  assert.equal(meta('description'), config.metadata.description);
  assert.equal(attrs(find('link', 'rel', 'canonical')).href, origin + '/');
  assert.ok(!(meta('robots') ?? '').includes('noindex'));
  assert.equal(meta('og:url'), origin + '/');
  assert.equal(meta('og:title'), config.metadata.title.default);
  assert.equal(meta('og:description'), config.metadata.description);
  assert.equal(meta('og:image'), origin + '/media/editor-screenshot.jpg');
  assert.equal(meta('twitter:image'), meta('og:image'));
  assert.equal(meta('twitter:card'), 'summary_large_image');
  assert.ok(meta('twitter:image:alt'));
  assert.equal(nodes.filter((n) => n.tagName === 'h1').length, 1);
});

test('Public page titles retain Zipzi 2D exactly once and social titles match the browser title', async () => {
  for (const [path, expected] of [
    ['dist/index.html', config.metadata.title.default],
    ['dist/404.html', 'Page not found | Zipzi 2D'],
  ]) {
    const elements = [];
    const collect = (node) => {
      if (node.tagName) elements.push(node);
      for (const child of node.childNodes ?? []) collect(child);
    };
    collect(parse(await readFile(path, 'utf8')));
    const titles = elements.filter(
      (node) => node.tagName === 'title' && node.namespaceURI === 'http://www.w3.org/1999/xhtml'
    );
    assert.equal(titles.length, 1);
    assert.equal(text(titles[0]), expected);
    assert.equal(text(titles[0]).match(/Zipzi 2D/g)?.length, 1);
    for (const [attribute, value] of [
      ['property', 'og:title'],
      ['name', 'twitter:title'],
    ]) {
      const social = elements.filter((node) => node.tagName === 'meta' && attrs(node)[attribute] === value);
      assert.equal(social.length, 1);
      assert.equal(attrs(social[0]).content, expected);
    }
  }
});

test('Real robots and well-formed sitemap files contain only canonical public pages', async () => {
  const robots = await readFile('dist/robots.txt', 'utf8');
  assert.match(robots, /^User-agent: \*/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.ok(robots.includes(`Sitemap: ${origin}/sitemap.xml`));
  assert.match(robots, /Disallow: \/jobs/);
  assert.match(robots, /Disallow: \/api\//);
  for (const name of ['sitemap.xml', 'sitemap-0.xml', 'sitemap-index.xml']) {
    const xml = await readFile(`dist/${name}`, 'utf8');
    assert.equal(XMLValidator.validate(xml), true);
    assert.ok(!xml.includes('<html'));
  }
  const parsed = new XMLParser().parse(await readFile('dist/sitemap.xml', 'utf8'));
  const urls = [parsed.urlset.url].flat().map((item) => item.loc);
  assert.deepEqual(
    urls.sort(),
    ['/', '/zh-cn/', '/zh-cn/guide/', '/ja/', '/ko/', '/zh-tw/'].map((route) => origin + route).sort()
  );
  const localized = new XMLParser({ ignoreAttributes: false }).parse(await readFile('dist/sitemap.xml', 'utf8'));
  const expectedAlternates = [
    ['zh-CN', '/zh-cn/'],
    ['en', '/'],
    ['ja', '/ja/'],
    ['ko', '/ko/'],
    ['zh-TW', '/zh-tw/'],
  ]
    .map(([lang, path]) => `${lang}:${origin}${path}`)
    .sort();
  for (const entry of localized.urlset.url) {
    if (entry.loc.startsWith(origin + '/zh-cn/guide/')) {
      const alternates = [entry['xhtml:link'] ?? []].flat();
      assert.ok(alternates.every((link) => link['@_href'] === entry.loc));
      continue;
    }
    assert.deepEqual(
      entry['xhtml:link'].map((link) => `${link['@_hreflang']}:${link['@_href']}`).sort(),
      expectedAlternates,
      `Every sitemap entry links to all five language versions: ${entry.loc}`
    );
  }
  const index = new XMLParser().parse(await readFile('dist/sitemap-index.xml', 'utf8'));
  assert.equal(index.sitemapindex.sitemap.loc, origin + '/sitemap-0.xml');
});

test('Every generated local link, fragment, script, stylesheet, and responsive image resolves', async () => {
  const brandSource = await readFile('src/assets/images/app-icon.svg', 'utf8');
  const ids = nodes.map((n) => attrs(n).id).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length);
  for (const node of nodes) {
    const a = attrs(node);
    const refs = [a.href, a.src, ...(a.srcset?.split(',').map((v) => v.trim().split(/\s+/)[0]) ?? [])].filter(Boolean);
    for (const ref of refs) {
      if (ref.startsWith('data:image/png;base64,')) {
        assert.equal(node.tagName, 'image', 'Only the reviewed SVG may embed its PNG');
        let ancestor = node.parentNode;
        while (ancestor && attrs(ancestor).id !== 'zipzi-brand-artwork') ancestor = ancestor.parentNode;
        assert.ok(ancestor, 'Embedded image belongs to the brand symbol');
        assert.ok(brandSource.includes(`xlink:href="${ref}"`), 'Embedded bytes match the reviewed SVG');
        continue;
      }
      const url = new URL(ref, origin + '/');
      if (url.origin !== origin) {
        assert.equal(node.tagName, 'a', 'No external runtime resources');
        continue;
      }
      if (url.hash && url.pathname === '/')
        assert.ok(ids.includes(decodeURIComponent(url.hash.slice(1))), `Missing fragment ${ref}`);
      const file = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
      assert.ok((await stat('dist' + file)).isFile(), `Missing local asset ${ref}`);
    }
    if (node.tagName === 'img') {
      assert.ok(a.alt !== undefined);
      assert.ok(a.width && a.height);
    }
  }
});

test('Only verified software facts are in structured data; no inherited template marketing', () => {
  const schema = JSON.parse(text(find('script', 'type', 'application/ld+json')));
  assert.equal(schema['@context'], 'https://schema.org');
  const app = schema['@graph'].find((item) => [item['@type']].flat().includes('SoftwareApplication'));
  assert.equal(app.name, 'Zipzi 2D');
  assert.deepEqual(app.operatingSystem, ['macOS', 'Windows (development prototype)']);
  assert.equal(app.url, origin + '/');
  assert.ok(app['@type'].includes('SoftwareSourceCode'));
  assert.equal(app.codeRepository, 'https://github.com/getzipzi/zipzi-2d');
  assert.equal(app.license, app.codeRepository + '/blob/main/LICENSING.md');
  assert.equal(app.isAccessibleForFree, true);
  for (const key of [
    'offers',
    'aggregateRating',
    'review',
    'downloadUrl',
    'softwareVersion',
    'datePublished',
    'dateModified',
  ])
    assert.equal(app[key], undefined);
  for (const marker of [
    'AstroWind',
    'Unsplash',
    'Decap',
    'google-site-verification',
    'G-XXXXXXXXXX',
    '@arthelokyo',
    'localhost',
    'https://clwai.cn',
  ])
    assert.ok(!html.includes(marker), `Template/retired-domain marker ${marker}`);
});

test('Custom 404 is a separate noindex artifact with a working home link', async () => {
  const notFound = await readFile('dist/404.html', 'utf8');
  assert.ok(notFound.includes('noindex'));
  assert.ok(notFound.includes('PAGE NOT FOUND'));
  assert.ok(notFound.includes('href="/"'));
  assert.notEqual(notFound, html);
});

test('All manifest bytes match, source files stay private, and output meets size budgets', async () => {
  for (const file of manifest.files) {
    assert.ok(!/(?:^|\/)(?:qa|scripts|tooling|tests|vendor|node_modules|\.git|\.env)(?:\/|$)/.test(file.path));
    assert.ok(!/\.(?:map|md|ts|zip|gz|key|pem)$/.test(file.path));
    const data = await readFile('dist/' + file.path);
    assert.equal(data.length, file.bytes);
    assert.equal(createHash('sha256').update(data).digest('hex'), file.sha256);
  }
  assert.ok(manifest.totalBytes < 2_700_000, 'Five-language static build under 2.7 MB');
  for (const file of manifest.files.filter((entry) => entry.path.endsWith('.html')))
    assert.ok(file.bytes < 180_000, `HTML page under 180 KB: ${file.path}`);
  assert.ok(
    manifest.files.filter((f) => f.path.endsWith('.js')).reduce((n, f) => n + f.bytes, 0) +
      nodes
        .filter((n) => n.tagName === 'script' && attrs(n).type !== 'application/ld+json')
        .reduce((n, node) => n + Buffer.byteLength(text(node)), 0) <
      15_000,
    'Site JavaScript under 15 KB'
  );
  assert.ok(
    manifest.files.filter((f) => f.path.endsWith('.css')).reduce((n, f) => n + f.bytes, 0) < 50_000,
    'CSS under 50 KB'
  );
});

test('Current product artwork is traceable and all browser/share images use the refreshed assets', async () => {
  for (const [path, hash, width, height] of [
    [
      'src/assets/images/editor-screenshot.webp',
      'f9f56252a5276b80874a343968443b36b83c23734d930e49fa2e8e11f436d585',
      1896,
      1272,
    ],
  ]) {
    const bytes = await readFile(path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, 'Match the reviewed product screenshot');
    const image = await sharp(bytes).metadata();
    assert.equal(image.width, width);
    assert.equal(image.height, height);
  }
  const wordmark = await readFile('src/assets/images/wordmark.svg', 'utf8');
  assert.equal(
    createHash('sha256').update(wordmark).digest('hex'),
    '0e15e34777200c395fcb08bf0f1a63f3b3484863e69e84514b903a0fb73dd446'
  );
  const marks = nodes.filter((n) => n.tagName === 'svg' && attrs(n).class === 'brand-wordmark');
  assert.equal(marks.length, 2);
  assert.ok(marks.every((n) => attrs(n).viewBox === '0 0 720 310'));
  const svg = await readFile('src/assets/images/app-icon.svg', 'utf8');
  assert.equal(
    createHash('sha256').update(svg).digest('hex'),
    '62a7878bdf71802084d2eb4a042f57f07980d9268970fd92a3ef50228c434cf2'
  );
  assert.doesNotMatch(svg, /<\?(?:xml)|<!DOCTYPE|<!ENTITY|<script\b|<foreignObject\b|\son[a-z]+\s*=/i);
  const svgNodes = [];
  function visitSvg(node) {
    if (node.tagName) svgNodes.push(node);
    for (const child of node.childNodes ?? []) visitSvg(child);
  }
  visitSvg(parse(svg));
  const svgIds = new Set(svgNodes.map((node) => attrs(node).id).filter(Boolean));
  for (const node of svgNodes) {
    assert.ok(!['script', 'foreignObject', 'style', 'animate', 'set'].includes(node.tagName));
    for (const attribute of node.attrs ?? []) {
      assert.ok(!/^on/i.test(attribute.name));
      if (attribute.name === 'href' || attribute.name === 'src') {
        const value = attribute.value;
        if (value.startsWith('#')) assert.ok(svgIds.has(value.slice(1)));
        else {
          assert.equal(node.tagName, 'image');
          assert.match(value, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
          assert.equal(Buffer.from(value.split(',')[1], 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        }
      }
      for (const match of attribute.value.matchAll(/url\(([^)]+)\)/g)) {
        assert.ok(match[1].startsWith('#') && svgIds.has(match[1].slice(1)), 'SVG paint references are local');
      }
    }
  }
  const symbol = find('symbol', 'id', 'zipzi-brand-artwork');
  assert.equal(attrs(symbol).viewBox, '-15.228533 -5 531.5 537');
  // Compare parsed drawing nodes to the
  // reviewed source. Attribute order and irrelevant formatting may differ.
  const drawing = (list) =>
    list.filter((n) => ['path', 'image', 'stop'].includes(n.tagName)).map((n) => ({ tag: n.tagName, attrs: attrs(n) }));
  const symbolNodes = [];
  const collect = (node) => {
    symbolNodes.push(node);
    for (const child of node.childNodes ?? []) collect(child);
  };
  collect(symbol);
  assert.deepEqual(drawing(symbolNodes), drawing(svgNodes));
  assert.equal(nodes.filter((n) => n.tagName === 'use' && attrs(n).href === '#zipzi-brand-artwork').length, 2);
  assert.ok(nodes.some((n) => n.tagName === 'svg' && attrs(n).class === 'brand-icon'));
  await assert.rejects(access('src/assets/images/app-icon.png'), { code: 'ENOENT' });
  assert.ok(manifest.files.every((file) => !file.path.includes('app-icon')));
  assert.doesNotMatch(html, /app-icon\.png|app-icon\.[\w-]+\.webp|zipzi-editor-icon-v3/);
  assert.equal(attrs(find('link', 'rel', 'icon')).href, '/favicon.png');
  assert.equal(attrs(find('link', 'rel', 'apple-touch-icon')).href, '/apple-touch-icon.png');
  for (const [path, width, height] of [
    ['dist/favicon.png', 96, 96],
    ['dist/apple-touch-icon.png', 180, 180],
    ['dist/media/editor-screenshot.jpg', 1896, 1272],
  ]) {
    const image = await sharp(path).metadata();
    assert.equal(image.width, width);
    assert.equal(image.height, height);
  }
  for (const [size, path] of [
    [96, 'dist/favicon.png'],
    [180, 'dist/apple-touch-icon.png'],
  ]) {
    const expected = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
    assert.deepEqual(await readFile(path), expected, 'Raster browser icons derive from the correct SVG');
  }
  assert.equal(meta('og:image:width'), '1896');
  assert.equal(meta('og:image:height'), '1272');
  const screenshot = nodes.find((node) => node.tagName === 'img');
  assert.ok(screenshot);
  assert.equal(attrs(screenshot).width, '1896');
  assert.equal(attrs(screenshot).height, '1272');
  assert.equal(attrs(screenshot).srcset.split(',').length, 4);
  for (const obsolete of ['editor-modeling', 'favicon.svg', '内置测试场景', '双菱形', '.kasane'])
    assert.ok(!html.includes(obsolete), `Old artwork metadata: ${obsolete}`);
});

test('Approved production domain and ICP filing are published together', () => {
  assert.equal(origin, 'https://zipzi2d.com');
  assert.ok(html.includes('浙ICP备2026015551号-2'));
  assert.ok(!html.includes('浙ICP备2026015551号-1'));
});

test('All languages have complete localized content, self canonicals, reciprocal hreflang and private 404s', async () => {
  const routes = [
    ['', 'en'],
    ['ja/', 'ja'],
    ['zh-tw/', 'zh-TW'],
    ['zh-cn/', 'zh-CN'],
    ['ko/', 'ko'],
  ];
  const messages = JSON.parse(await readFile('src/i18n/messages.json', 'utf8'));
  for (const translations of Object.values(messages)) {
    for (const locale of ['ja', 'zh-tw', 'en', 'ko']) assert.ok(translations[locale]?.trim(), `Missing ${locale}`);
  }
  for (const [prefix, lang] of routes) {
    const page = await readFile(`dist/${prefix}index.html`, 'utf8');
    const elements = [];
    const collect = (n) => {
      if (n.tagName) elements.push(n);
      for (const c of n.childNodes ?? []) collect(c);
    };
    collect(parse(page));
    assert.equal(attrs(elements.find((n) => n.tagName === 'html')).lang, lang);
    assert.equal(
      attrs(elements.find((n) => n.tagName === 'link' && attrs(n).rel === 'canonical')).href,
      `${origin}/${prefix}`
    );
    const alternates = elements.filter((n) => n.tagName === 'link' && attrs(n).rel === 'alternate').map(attrs);
    assert.equal(alternates.length, 6);
    for (const [target, code] of routes)
      assert.ok(alternates.some((a) => a.hreflang === code && a.href === `${origin}/${target}`));
    assert.ok(alternates.some((a) => a.hreflang === 'x-default' && a.href === origin + '/'));
    const description = attrs(elements.find((n) => n.tagName === 'meta' && attrs(n).name === 'description')).content;
    const expectedTitle = prefix
      ? messages[config.metadata.title.default][prefix.slice(0, -1)]
      : config.metadata.title.default;
    const pageTitle = text(elements.find((n) => n.tagName === 'title'));
    assert.equal(pageTitle, expectedTitle);
    assert.equal(pageTitle.match(/Zipzi 2D/g)?.length, 1);
    assert.match(pageTitle, /Live2D Cubism.*Spine/);
    assert.match(description, /Live2D Cubism.*Spine/);
    assert.match(description, /Spine JSON|Spine の JSON/);
    assert.match(text(elements.find((n) => attrs(n).class === 'hero-positioning')), /Live2D Cubism.*Spine/);
    for (const [attribute, value] of [
      ['property', 'og:title'],
      ['name', 'twitter:title'],
    ]) {
      assert.equal(
        attrs(elements.find((n) => n.tagName === 'meta' && attrs(n)[attribute] === value)).content,
        expectedTitle
      );
    }
    assert.equal(elements.filter((n) => n.tagName === 'meta' && attrs(n).property === 'og:locale:alternate').length, 4);
    if (prefix) assert.notEqual(description, config.metadata.description);
    const schema = JSON.parse(
      text(elements.find((n) => n.tagName === 'script' && attrs(n).type === 'application/ld+json'))
    );
    assert.equal(schema['@graph'][0].inLanguage, lang);
    assert.equal(schema['@graph'][0].url, `${origin}/${prefix}`);
    assert.equal(schema['@graph'][1].description, description);
    const webpage = schema['@graph'].find((item) => item['@type'] === 'WebPage');
    assert.equal(webpage.url, `${origin}/${prefix}`);
    assert.equal(webpage.name, pageTitle);
    assert.equal(webpage.description, description);
    assert.equal(webpage.inLanguage, lang);
    assert.equal(webpage.isPartOf['@id'], schema['@graph'][0]['@id']);
    assert.equal(webpage.mainEntity['@id'], schema['@graph'][1]['@id']);
    assert.ok(page.includes('浙ICP备2026015551号-2'));
    const error = await readFile(`dist/${prefix}404.html`, 'utf8');
    assert.match(error, /noindex/);
    assert.ok(error.includes(`lang="${lang}"`));
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, test } from 'node:test';
import seoHandler from '../api/seo';
import sitemapHandler from '../api/sitemap';
import { getAdUrl, isPubliclyIndexableAd, isUnitedKingdomCountry } from '../src/utils';
import { normalizeDescription } from '../src/utils/textFormatter';

const originalFetch = globalThis.fetch;
const ads = [
  { id: 'TESTBLUE123', title: 'Blue test boat', description: 'Unique blue listing text.', city: 'Eastleigh', price: 12000 },
  { id: 'TESTTRAILER456', title: 'Trailer test listing', description: 'Unique trailer listing text.', city: 'Southampton', price: 900 },
  { id: 'TESTSAIL789', title: 'Sailing test vessel', description: 'Unique sailing listing text.', city: 'Hamble', price: 55000 },
];

after(() => {
  globalThis.fetch = originalFetch;
});

function makeResponse() {
  let statusCode = 0;
  let headers: Record<string, string> = {};
  let body = '';
  return {
    response: {
      writeHead(status: number, responseHeaders: Record<string, string>) {
        statusCode = status;
        headers = responseHeaders;
      },
      end(content: string) {
        body = content;
      },
    },
    get statusCode() { return statusCode; },
    get headers() { return headers; },
    get body() { return body; },
  };
}

for (const ad of ads) {
  test(`SEO HTML is unique and canonical for ${ad.id}, even on an alias path`, async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      fields: {
        title: { stringValue: ad.title },
        description: { stringValue: ad.description },
        city: { stringValue: ad.city },
        country: { stringValue: 'United Kingdom' },
        price: { integerValue: String(ad.price) },
        status: { stringValue: 'approved' },
        images: { arrayValue: { values: [] } },
      },
    }), { status: 200 });

    const capture = makeResponse();
    const idParam = `wrong-alias-slug-${ad.id}`;
    await seoHandler({
      url: `/listing/${idParam}`,
      query: { slugAndId: idParam },
    } as any, capture.response as any);

    const canonical = `https://www.connectboat.co.uk${getAdUrl(ad)}`;
    const description = normalizeDescription(ad.description).substring(0, 160);
    assert.equal(capture.statusCode, 200);
    assert.equal((capture.body.match(/<link\b[^>]*\brel="canonical"/g) || []).length, 1);
    assert.ok(capture.body.includes(`<link rel="canonical" href="${canonical}" data-rh="true" />`));
    assert.ok(capture.body.includes(`<title data-rh="true">${ad.title} - ${ad.city} | ConnectBoat</title>`));
    assert.ok(capture.body.includes(`<meta name="description" content="${description}" data-rh="true" />`));
    assert.ok(capture.body.includes(`<noscript><main class="seo-listing-content"><article><h1>${ad.title}</h1>`));
    assert.ok(capture.body.includes(ad.description));
    assert.ok(capture.body.includes(`href="${canonical}"`));
    assert.ok(!capture.body.includes('href="https://www.connectboat.co.uk/"'));
  });
}

test('dynamic sitemap uses the same official ad URLs and keeps the /listing redirect', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify(ads.map((ad) => ({
    document: {
      name: `projects/navlink-489413/databases/db/documents/ads/${ad.id}`,
      fields: {
        title: { stringValue: ad.title },
        description: { stringValue: ad.description },
        status: { stringValue: 'approved' },
        images: { arrayValue: { values: [] } },
      },
    },
  }))), { status: 200 });

  const capture = makeResponse();
  await sitemapHandler({ url: '/sitemap.xml' } as any, capture.response as any);
  for (const ad of ads) {
    assert.ok(capture.body.includes(`https://www.connectboat.co.uk${getAdUrl(ad)}`));
  }

  const vercelConfig = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  assert.ok(vercelConfig.redirects.some((redirect: any) =>
    redirect.source === '/listing/:slugAndId' &&
    redirect.destination === '/anuncio/:slugAndId' &&
    redirect.permanent === true
  ));
  assert.ok(vercelConfig.rewrites.some((rewrite: any) =>
    rewrite.source === '/sitemap.xml' && rewrite.destination === '/api/sitemap'
  ));
});

test('React listing metadata uses the server and sitemap URL and description rules', () => {
  const reactSource = fs.readFileSync('src/pages/AdDetails.tsx', 'utf8');
  assert.ok(reactSource.includes('<title>{ad.title} - {ad.city || \'United Kingdom\'} | ConnectBoat</title>'));
  assert.ok(reactSource.includes('content={seoDescriptionSnippet}'));
  assert.ok(reactSource.includes('content={`https://www.connectboat.co.uk${getAdUrl(ad)}`}'));
  assert.ok(reactSource.includes("const seoDescription = normalizedDescription || 'Check out this boat & marine listing on ConnectBoat!';"));
  assert.ok(reactSource.includes("isPubliclyIndexableAd(ad) ? 'index, follow' : 'noindex, nofollow'"));
  assert.ok(reactSource.includes('isPubliclyIndexableAd(ad) && <link rel="canonical"'));
  assert.ok(reactSource.includes('isUnitedKingdomCountry(ad.country)'));
  const serverSource = fs.readFileSync('api/seo.ts', 'utf8');
  assert.ok(serverSource.includes('data-rh="true"'), 'server SEO tags are reused by react-helmet-async');
  assert.ok(serverSource.includes('isPubliclyIndexableAd(adDataEx)'));
});

test('hidden, archived, deleted, expired and non-approved ads are not indexable', () => {
  for (const ad of [
    { status: 'approved', isHidden: true },
    { status: 'approved', isArchived: true },
    { status: 'approved', deleted: true },
    { status: 'approved', isDeleted: true },
    { status: 'archived' },
    { status: 'expired' },
    { status: 'pending' },
  ]) assert.equal(isPubliclyIndexableAd(ad), false);
  assert.equal(isPubliclyIndexableAd({ status: 'approved' }), true);
});

test('server SEO route rejects hidden, archived and deleted listings', async () => {
  for (const flags of [{ isHidden: true }, { isArchived: true }, { deleted: true }, { isDeleted: true }]) {
    globalThis.fetch = async () => new Response(JSON.stringify({ fields: {
      title: { stringValue: 'Private listing' }, description: { stringValue: 'Private content' },
      status: { stringValue: 'approved' },
      ...Object.fromEntries(Object.entries(flags).map(([key, value]) => [key, { booleanValue: value }])),
    } }), { status: 200 });
    const capture = makeResponse();
    await seoHandler({ url: '/anuncio/private-PRIVATE123', query: { slugAndId: 'private-PRIVATE123' } } as any, capture.response as any);
    assert.equal(capture.statusCode, 404);
    assert.equal(capture.headers['X-Robots-Tag'], 'noindex');
  }
});

test('UK country variants map to GBP', () => {
  assert.equal(isUnitedKingdomCountry('United Kingdom'), true);
  assert.equal(isUnitedKingdomCountry('Reino Unido'), true);
  assert.equal(isUnitedKingdomCountry('Portugal'), false);
});

test('server price metadata uses GBP for both UK country spellings', async () => {
  for (const country of ['United Kingdom', 'Reino Unido']) {
    globalThis.fetch = async () => new Response(JSON.stringify({ fields: {
      title: { stringValue: 'Country currency listing' }, description: { stringValue: 'Unique listing content' },
      country: { stringValue: country }, price: { integerValue: '1000' }, status: { stringValue: 'approved' },
    } }), { status: 200 });
    const capture = makeResponse();
    await seoHandler({ url: '/anuncio/currency-CURRENCY123', query: { slugAndId: 'currency-CURRENCY123' } } as any, capture.response as any);
    assert.ok(capture.body.includes('<meta property="product:price:currency" content="GBP" data-rh="true" />'));
  }
});

test('sitemap prefers updatedAt and excludes deleted or hidden ads', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify([
    { document: { name: 'projects/p/databases/d/documents/ads/UPDATED1', fields: {
      title: { stringValue: 'Updated listing' }, description: { stringValue: 'With content' },
      status: { stringValue: 'approved' }, createdAt: { timestampValue: '2025-01-01T00:00:00Z' },
      updatedAt: { timestampValue: '2026-12-01T00:00:00Z' },
    } } },
    { document: { name: 'projects/p/databases/d/documents/ads/HIDDEN2', fields: {
      title: { stringValue: 'Hidden listing' }, description: { stringValue: 'With content' },
      status: { stringValue: 'approved' }, isHidden: { booleanValue: true },
    } } },
    { document: { name: 'projects/p/databases/d/documents/ads/DELETED3', fields: {
      title: { stringValue: 'Deleted listing' }, description: { stringValue: 'With content' },
      status: { stringValue: 'approved' }, deleted: { booleanValue: true },
    } } },
  ]), { status: 200 });
  const capture = makeResponse();
  await sitemapHandler({ url: '/sitemap.xml' } as any, capture.response as any);
  assert.equal(capture.statusCode, 200);
  assert.ok(capture.body.includes('2026-12-01'));
  assert.ok(!capture.body.includes('HIDDEN2'));
  assert.ok(!capture.body.includes('DELETED3'));
});

test('sitemap returns retryable error when both Firestore reads fail', async () => {
  globalThis.fetch = async () => { throw new Error('temporary Firestore outage'); };
  const capture = makeResponse();
  await sitemapHandler({ url: '/sitemap.xml' } as any, capture.response as any);
  assert.equal(capture.statusCode, 503);
  assert.equal(capture.headers['Retry-After'], '30');
  assert.equal(capture.headers['Cache-Control'], 'no-store');
});

test('Firebase temporary failure returns 503 with Retry-After, not 404', async () => {
  globalThis.fetch = async () => { throw new Error('temporary Firestore outage'); };
  process.env.FIREBASE_SERVICE_ACCOUNT = '{}';

  const capture = makeResponse();
  const adId = 'TEMPFAIL123';
  await seoHandler({
    url: `/anuncio/test-listing-${adId}`,
    query: { slugAndId: `test-listing-${adId}` },
  } as any, capture.response as any);

  assert.equal(capture.statusCode, 503);
  assert.equal(capture.headers['Retry-After'], '30');
  assert.equal(capture.headers['Cache-Control'], 'no-store');
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
});


test('SEO HTML removes template tags even when Vite emits plain void tags, spaces or single quotes', async (t) => {
  const template = `<!doctype html><html><head>
    <title data-test="old">Generic title</title>
    <link href="https://www.connectboat.co.uk/" rel = 'canonical'>
    <meta content="Generic description" name='description'>
    <meta name="robots" content="index, follow">
    <meta content="Generic OG" property = 'og:title'>
    <meta name="twitter:title" content="Generic tweet">
    <meta property="product:price:currency" content="EUR">
    <link rel="manifest" href="/manifest.json">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head><body><div id="root"></div></body></html>`;
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (...args: any[]) => {
    if (typeof args[0] === 'string' && args[0].endsWith('index.html')) return template;
    return (originalRead as any)(...args);
  });
  globalThis.fetch = async () => new Response(JSON.stringify({ fields: {
    title: { stringValue: 'Regression listing' },
    description: { stringValue: 'Individual description' },
    city: { stringValue: 'Eastleigh' },
    price: { integerValue: '1000' },
    country: { stringValue: 'United Kingdom' },
    status: { stringValue: 'approved' },
  } }), { status: 200 });
  const capture = makeResponse();
  await seoHandler({ url: '/anuncio/regression-REG123', query: { slugAndId: 'regression-REG123' } } as any, capture.response as any);
  assert.equal(capture.statusCode, 200);
  for (const pattern of [
    /<title\b/gi,
    /<link\b[^>]*rel="canonical"/gi,
    /<meta\b[^>]*name="description"/gi,
    /<meta\b[^>]*name="robots"/gi,
    /<meta\b[^>]*property="og:title"/gi,
    /<meta\b[^>]*name="twitter:title"/gi,
    /<meta\b[^>]*property="product:price:currency"/gi,
  ]) assert.equal((capture.body.match(pattern) || []).length, 1, String(pattern));
  assert.ok(!capture.body.includes('Generic'));
  assert.ok(capture.body.includes('https://www.connectboat.co.uk/anuncio/regression-listing-REG123'));
  assert.ok(capture.body.includes('href="/manifest.json"'));
  assert.ok(capture.body.includes('name="viewport"'));
});

test('listing SEO is routed and replaces initial head tags before mounting Helmet', () => {
  const appSource = fs.readFileSync('src/App.tsx', 'utf8');
  const listingSource = fs.readFileSync('src/pages/AdDetails.tsx', 'utf8');
  const routeSource = fs.readFileSync('src/components/ListingSeo.tsx', 'utf8');
  assert.ok(appSource.indexOf('<RouteDefaultSeo>') > appSource.indexOf('<Router>'));
  assert.ok(listingSource.includes('<InitialListingSeo />'));
  assert.ok(listingSource.includes('<Helmet>'));
  assert.ok(routeSource.includes('return isListingSeoPath(pathname) ? null : <Helmet>'));
  assert.ok(routeSource.includes('head.querySelectorAll(listingSeoSelector)'));
  const mainSource = fs.readFileSync('src/main.tsx', 'utf8');
  assert.ok(mainSource.indexOf('prepareClientSeo(document.head') < mainSource.indexOf('createRoot(document.getElementById'));
});

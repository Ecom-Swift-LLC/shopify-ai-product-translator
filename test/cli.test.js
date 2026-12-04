'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../src/cli');
const { parseCsv, toCsv } = require('../src/csv');
const { parseDraftsCsv, inert, revive } = require('../src/drafts');
const { pendingFields, toResource, findPending } = require('../src/resources');
const { ShopifyGraphQLClient } = require('../src/graphql-client');
const { item, digestOf, fakeShopify, fakeAnthropic, message, io } = require('./helpers');

// Marks rows approved, optionally editing cells first.
function approve(csv, edit = () => {}) {
  const [header, ...rows] = parseCsv(csv);
  return toCsv([header, ...rows.map((cols) => {
    const row = Object.fromEntries(header.map((h, i) => [h, cols[i]]));
    row.approve = 'yes';
    edit(row);
    return header.map((h) => row[h]);
  })]);
}

async function drafted(records, extra = []) {
  const t = io();
  const shopify = fakeShopify(records);
  const code = await run(['draft', '--locale', 'fr', '--out', 'd.csv', ...extra], { ...t.deps, shopify, anthropic: fakeAnthropic() });
  return { t, shopify, code, csv: t.files.get('d.csv') };
}

const writes = (shopify) => shopify.calls.filter((c) => c.query.includes('TranslatorRegister'));

test('pending fields are the missing and outdated ones, never the handle', () => {
  const resource = toResource({
    resourceId: 'x',
    translatableContent: [{ key: 'title', value: 'A', digest: 'd' }, { key: 'body_html', value: 'B', digest: 'e' }, { key: 'meta_title', value: '', digest: 'f' }],
    translations: [{ key: 'title', value: 'A fr', outdated: true }],
  });
  const keys = ['title', 'body_html', 'meta_title'];
  assert.deepEqual(pendingFields(resource, keys).map((f) => [f.key, f.status]), [['title', 'outdated'], ['body_html', 'missing']]);
  assert.deepEqual(pendingFields(resource, keys, { missingOnly: true }).map((f) => f.key), ['body_html']);
});

test('findPending paginates and honours the limit', async () => {
  const records = Array.from({ length: 120 }, (_, i) => item(i + 1));
  assert.equal((await findPending(fakeShopify(records), { locale: 'fr' })).found.length, 120);
  const limited = await findPending(fakeShopify(records), { locale: 'fr', limit: 3 });
  assert.equal(limited.found.length, 3);
  assert.equal(limited.scanned, 3);
});

test('audit counts missing and outdated fields and exits 1', async () => {
  const t = io();
  const records = [item(1), item(2, {}, { title: { value: 'Sac', outdated: true }, body_html: { value: '<p>x</p>' } })];
  assert.equal(await run(['audit', '--locale', 'fr'], { ...t.deps, shopify: fakeShopify(records) }), 1);
  assert.match(t.text(), /Scanned 2 of your products for French \(fr\): 2 need work\./);
  assert.match(t.text(), /title\s+1 missing, 1 outdated/);
  assert.match(t.text(), /body_html\s+1 missing, 0 outdated/);
});

test('audit exits 0 when everything is translated', async () => {
  const t = io();
  const records = [item(1, {}, { title: { value: 'Sac' }, body_html: { value: '<p>x</p>' } })];
  assert.equal(await run(['audit', '--locale', 'fr'], { ...t.deps, shopify: fakeShopify(records) }), 0);
});

test('the primary or an unknown locale is refused', async () => {
  const shopify = fakeShopify([]);
  await assert.rejects(run(['audit', '--locale', 'en'], { ...io().deps, shopify }), /primary language.*Available: fr, de/);
  await assert.rejects(run(['audit', '--locale', 'xx'], { ...io().deps, shopify }), /no locale "xx"/);
});

test('bad options are errors', async () => {
  await assert.rejects(run(['audit'], io().deps), /--locale is required/);
  await assert.rejects(run(['audit', '--locale', 'fr', '--type', 'toString'], io().deps), /--type must be one of/);
  await assert.rejects(run(['audit', '--locale', 'fr', '--keys', 'handle'], io().deps), /Unsupported field/);
  await assert.rejects(run(['audit', '--locale', 'fr', '--limit', '0'], io().deps), /--limit/);
  await assert.rejects(run(['apply', 'd.csv', '--wrte'], io().deps), /Unknown option --wrte/);
  await assert.rejects(run(['toString'], io().deps), /Unknown command/);
});

test('draft writes one unapproved row per field and never writes to the store', async () => {
  const { shopify, code, csv } = await drafted([item(1)]);
  assert.equal(code, 0);
  const { rows } = parseDraftsCsv(csv);
  assert.deepEqual(rows.map((r) => [r.key, r.status, r.approve]), [['title', 'missing', ''], ['body_html', 'missing', '']]);
  assert.equal(rows[0].proposed_translation, 'FR Canvas Tote Bag');
  assert.equal(rows[0].source_digest, digestOf('Canvas Tote Bag'));
  assert.equal(writes(shopify).length, 0);
});

test('a failed item is recorded in the notes and the exit code is 1', async () => {
  const t = io();
  const anthropic = fakeAnthropic(() => message('', { stop_reason: 'refusal' }));
  const code = await run(['draft', '--locale', 'fr', '--out', 'd.csv'], { ...t.deps, shopify: fakeShopify([item(1)]), anthropic });
  assert.equal(code, 1);
  assert.match(parseDraftsCsv(t.files.get('d.csv')).rows[0].notes, /not drafted: Claude declined/);
});

test('apply is a dry run until --write', async () => {
  const { t, shopify, csv } = await drafted([item(1)]);
  t.files.set('d.csv', approve(csv));
  assert.equal(await run(['apply', 'd.csv'], { ...t.deps, shopify }), 0);
  assert.match(t.text(), /Dry run: 2 to update, 0 skipped, 0 invalid/);
  assert.equal(writes(shopify).length, 0);
});

test('apply --write sends one mutation per item with the source digests, then skips on re-run', async () => {
  const { t, shopify, csv } = await drafted([item(1), item(2)]);
  t.files.set('d.csv', approve(csv));
  assert.equal(await run(['apply', 'd.csv', '--write'], { ...t.deps, shopify }), 0);
  assert.equal(writes(shopify).length, 2);
  assert.deepEqual(writes(shopify)[0].variables.translations[0], {
    locale: 'fr', key: 'title', value: 'FR Canvas Tote Bag', translatableContentDigest: digestOf('Canvas Tote Bag'),
  });
  await run(['apply', 'd.csv', '--write'], { ...t.deps, shopify });
  assert.equal(writes(shopify).length, 2);
  assert.match(t.text(), /Updated 0, failed 0, skipped 4, invalid 0/);
});

test('changed source text is skipped even with --force', async () => {
  const { t, shopify, csv } = await drafted([item(1)], ['--keys', 'title']);
  shopify.records[0].content.title = 'Canvas Tote Bag XL';
  t.files.set('d.csv', approve(csv));
  await run(['apply', 'd.csv', '--write', '--force'], { ...t.deps, shopify });
  assert.match(t.text(), /Source text changed/);
  assert.equal(writes(shopify).length, 0);
});

test('a translation added by someone else is kept unless --force', async () => {
  const { t, shopify, csv } = await drafted([item(1)], ['--keys', 'title']);
  shopify.records[0].translations.title = { value: 'Cabas en toile' };
  t.files.set('d.csv', approve(csv));
  await run(['apply', 'd.csv', '--write'], { ...t.deps, shopify });
  assert.equal(writes(shopify).length, 0);
  await run(['apply', 'd.csv', '--write', '--force'], { ...t.deps, shopify });
  assert.equal(writes(shopify).length, 1);
});

test('an edit by the reviewer that breaks the HTML is invalid', async () => {
  const { t, shopify, csv } = await drafted([item(1)], ['--keys', 'body_html']);
  t.files.set('d.csv', approve(csv, (row) => { row.proposed_translation = '<p>Toile</p>'; }));
  assert.equal(await run(['apply', 'd.csv', '--write'], { ...t.deps, shopify }), 1);
  assert.match(t.text(), /invalid {2}row 2 .*HTML changed/);
  assert.equal(writes(shopify).length, 0);
});

test('empty proposals, unknown items and duplicate rows are invalid', async () => {
  const { t, shopify, csv } = await drafted([item(1)], ['--keys', 'title']);
  const [header, row] = parseCsv(approve(csv));
  const at = (name) => header.indexOf(name);
  const empty = [...row]; empty[at('proposed_translation')] = '';
  const unknown = [...row]; unknown[at('resource_id')] = 'gid://shopify/Product/999';
  t.files.set('d.csv', toCsv([header, empty, unknown, row, row]));
  assert.equal(await run(['apply', 'd.csv'], { ...t.deps, shopify }), 1);
  assert.match(t.text(), /1 to update, 0 skipped, 3 invalid/);
});

test('user errors from Shopify are reported as failures', async () => {
  const { t, shopify, csv } = await drafted([item(1, { title: 'REJECT' })], ['--keys', 'title']);
  t.files.set('d.csv', approve(csv));
  assert.equal(await run(['apply', 'd.csv', '--write'], { ...t.deps, shopify }), 1);
  assert.match(t.text(), /failed .*Locale is not enabled/);
});

test('nothing happens without approval, and a CSV without the columns is refused', async () => {
  const { t, csv } = await drafted([item(1)]);
  t.files.set('d.csv', csv);
  assert.equal(await run(['apply', 'd.csv', '--write'], t.deps), 0);
  assert.match(t.text(), /No approved rows/);
  t.files.set('bad.csv', 'resource_id,approve\n1,yes\n');
  await assert.rejects(run(['apply', 'bad.csv'], t.deps), /Missing column\(s\): locale, key/);
});

test('formula guarding round-trips exactly', () => {
  for (const value of ['=SUM(A1)', '-20% today', "'=quoted", '+1', 'plain', "'plain"]) {
    assert.equal(revive(inert(value)), value);
  }
  assert.equal(inert('=1'), "'=1");
});

test('throttled requests are retried', async () => {
  let calls = 0;
  const client = new ShopifyGraphQLClient({
    shop: 'demo.myshopify.com',
    accessToken: 'test',
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? new Response('', { status: 429 })
        : new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    },
  });
  assert.deepEqual(await client.query('{ ok }'), { ok: true });
  assert.equal(calls, 2);
});

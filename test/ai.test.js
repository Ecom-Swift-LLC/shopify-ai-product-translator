'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRequest, parseJsonResponse, translateFields, schemaFor, MAX_SOURCE_CHARS } = require('../src/ai');
const { LOCALES, fakeAnthropic, message } = require('./helpers');

const FRENCH = LOCALES[1];
const FIELDS = [{ key: 'title', source: 'Canvas Tote Bag' }, { key: 'body_html', source: '<p>Cotton.</p>' }];

test('one request per item, with a schema listing exactly the requested fields', () => {
  const req = buildRequest(FIELDS, FRENCH);
  assert.equal(req.model, 'claude-opus-5-5');
  assert.deepEqual(req.output_config, { effort: 'medium', format: { type: 'json_schema', schema: schemaFor(FIELDS) } });
  assert.deepEqual(req.output_config.format.schema.required, ['title', 'body_html']);
  assert.deepEqual(req.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(req.fallbacks, 'default');
});

test('the prompt names the language, kept names and tone', () => {
  const { system } = buildRequest(FIELDS, FRENCH, { keep: ['Acme', 'TrailCore'], tone: 'informal' });
  assert.match(system, /French \(locale fr\)/);
  assert.match(system, /Never translate these names: Acme, TrailCore\./);
  assert.match(system, /Tone of voice requested by the merchant: informal/);
});

test('no fallback for models that do not support it, or when disabled', () => {
  assert.equal(buildRequest(FIELDS, FRENCH, { model: 'claude-haiku-5-5' }).fallbacks, undefined);
  assert.equal(buildRequest(FIELDS, FRENCH, { fallback: false }).betas, undefined);
});

test('refusals, truncation and bad JSON become readable errors', () => {
  assert.throws(() => parseJsonResponse(message('', { stop_reason: 'refusal', stop_details: { category: 'bio' } })), /declined.*bio/);
  assert.throws(() => parseJsonResponse(message('{"ti', { stop_reason: 'max_tokens' })), /cut off/);
  assert.throws(() => parseJsonResponse(message('nope')), /not valid JSON/);
});

test('oversized source text is rejected before any request is made', async () => {
  const client = fakeAnthropic();
  await assert.rejects(translateFields(client, [{ key: 'body_html', source: 'x'.repeat(MAX_SOURCE_CHARS + 1) }], FRENCH), /over the 20000 limit/);
  assert.equal(client.requests.length, 0);
});

test('only requested keys are returned', async () => {
  const client = fakeAnthropic(() => message({ title: 'Sac', extra: 'x' }));
  assert.deepEqual(await translateFields(client, FIELDS, FRENCH), { title: 'Sac', body_html: '' });
});

test('the real Anthropic SDK sends the request body to /v1/messages', async () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const Client = Anthropic.default || Anthropic;
  const captured = [];
  const client = new Client({
    apiKey: 'test-key',
    maxRetries: 0,
    fetch: async (url, init) => {
      captured.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
      return new Response(JSON.stringify(message({ title: 'Sac', body_html: '<p>Coton.</p>' })), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const result = await translateFields(client, FIELDS, FRENCH);
  assert.equal(result.title, 'Sac');
  const [{ url, headers, body }] = captured;
  assert.match(url, /\/v1\/messages(\?|$)/);
  assert.match(headers.get('anthropic-beta') || '', /server-side-fallback-2026-07-01/);
  assert.equal(body.fallbacks, 'default');
  assert.equal(body.max_tokens, 16000);
  assert.deepEqual(body.output_config.format.schema, schemaFor(FIELDS));
});

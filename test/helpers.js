'use strict';

// Test doubles: a fake Shopify Admin client holding translatable products in memory, and a
// fake Anthropic client that returns canned structured output.

const LOCALES = [
  { locale: 'en', name: 'English', primary: true, published: true },
  { locale: 'fr', name: 'French', primary: false, published: true },
  { locale: 'de', name: 'German', primary: false, published: false },
];

// `content`: { key: sourceText }. `translations`: { key: { value, outdated } }.
function item(n = 1, content = {}, translations = {}) {
  return {
    id: `gid://shopify/Product/${n}`,
    content: {
      title: 'Canvas Tote Bag',
      body_html: '<p>Heavy <strong>cotton</strong> canvas, 38 cm wide.</p>',
      handle: `canvas-tote-${n}`,
      ...content,
    },
    translations: { ...translations },
  };
}

const digestOf = (value) => `digest:${value}`;

function node(record) {
  return {
    resourceId: record.id,
    translatableContent: Object.entries(record.content).map(([key, value]) => ({ key, value, digest: digestOf(value), locale: 'en' })),
    translations: Object.entries(record.translations).map(([key, t]) => ({ key, value: t.value, outdated: Boolean(t.outdated) })),
  };
}

function fakeShopify(records) {
  const calls = [];
  return {
    calls,
    records,
    async query(query, variables) {
      calls.push({ query, variables });
      if (query.includes('TranslatorLocales')) return { shopLocales: LOCALES };
      if (query.includes('TranslatorResourcesById')) {
        return {
          translatableResourcesByIds: {
            nodes: records.filter((r) => variables.ids.includes(r.id)).map(node),
          },
        };
      }
      if (query.includes('TranslatorResources(')) {
        const start = variables.after ? Number(variables.after) : 0;
        const page = records.slice(start, start + variables.first);
        const end = start + page.length;
        return {
          translatableResources: { nodes: page.map(node), pageInfo: { hasNextPage: end < records.length, endCursor: String(end) } },
        };
      }
      if (query.includes('TranslatorRegister')) {
        const record = records.find((r) => r.id === variables.resourceId);
        if (record.content.title === 'REJECT') {
          return { translationsRegister: { translations: null, userErrors: [{ field: ['translations'], message: 'Locale is not enabled', code: 'INVALID' }] } };
        }
        for (const t of variables.translations) record.translations[t.key] = { value: t.value, outdated: false };
        return { translationsRegister: { translations: variables.translations.map((t) => ({ key: t.key })), userErrors: [] } };
      }
      throw new Error(`Unexpected query: ${query.slice(0, 40)}`);
    },
  };
}

function message(json, extra = {}) {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: typeof json === 'string' ? json : JSON.stringify(json) }],
    usage: { input_tokens: 10, output_tokens: 10 },
    ...extra,
  };
}

// "Translates" by prefixing the text inside the first tag, or the whole plain string.
const fakeTranslation = (source) => (source.startsWith('<p>') ? source.replace('<p>', '<p>FR ') : `FR ${source}`);

function responder() {
  return (request) => {
    const source = JSON.parse(request.messages[0].content.replace(/^[^{]*/, ''));
    return message(Object.fromEntries(Object.entries(source).map(([k, v]) => [k, fakeTranslation(v)])));
  };
}

function fakeAnthropic(respond = responder()) {
  const requests = [];
  const create = async (request) => {
    requests.push(request);
    return respond(request, requests.length);
  };
  return { requests, messages: { create }, beta: { messages: { create } } };
}

function io() {
  const out = [];
  const files = new Map();
  return {
    files,
    text: () => out.join(''),
    deps: {
      env: {},
      out: (t) => out.push(t),
      err: () => {},
      readFile: (p) => {
        if (!files.has(p)) throw new Error(`no file ${p}`);
        return files.get(p);
      },
      writeFile: (p, t) => files.set(p, t),
    },
  };
}

module.exports = { LOCALES, item, digestOf, fakeShopify, fakeAnthropic, responder, message, io };

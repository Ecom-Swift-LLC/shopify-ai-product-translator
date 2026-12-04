'use strict';

const { LOCALES_QUERY, RESOURCES_QUERY, RESOURCES_BY_ID_QUERY, REGISTER_MUTATION } = require('./queries');

// What each --type means to the Admin API, and which fields are translated. URL handles are
// left out on purpose: translating them changes storefront URLs.
const TYPES = {
  products: { resourceType: 'PRODUCT', keys: ['title', 'body_html', 'product_type', 'meta_title', 'meta_description'] },
  collections: { resourceType: 'COLLECTION', keys: ['title', 'body_html', 'meta_title', 'meta_description'] },
};

const PAGE_SIZE = 50;

async function fetchLocales(client) {
  const data = await client.query(LOCALES_QUERY);
  return data.shopLocales;
}

// Resolves a --locale value against the store. Throws if it cannot be translated into.
async function requireTargetLocale(client, code) {
  const locales = await fetchLocales(client);
  const found = locales.find((l) => l.locale.toLowerCase() === String(code).toLowerCase());
  const targets = locales.filter((l) => !l.primary).map((l) => l.locale);
  const hint = targets.length ? `Available: ${targets.join(', ')}.` : 'Add a language in the Shopify admin first.';
  if (!found) throw new Error(`The store has no locale "${code}". ${hint}`);
  if (found.primary) {
    throw new Error(`"${found.locale}" is the store's primary language, so there is nothing to translate into. ${hint}`);
  }
  return found;
}

// Normalises a translatableResource node into { id, title, fields: { key: {...} } }.
function toResource(node) {
  const translations = new Map((node.translations || []).map((t) => [t.key, t]));
  const fields = {};
  for (const content of node.translatableContent || []) {
    const translation = translations.get(content.key);
    fields[content.key] = {
      key: content.key,
      source: content.value || '',
      digest: content.digest,
      translation: translation ? translation.value || '' : '',
      outdated: Boolean(translation && translation.outdated),
    };
  }
  const title = fields.title ? fields.title.source : '';
  return { id: node.resourceId, title, fields };
}

// Fields of one resource that need work: source text exists and the translation is missing,
// or (unless missingOnly) was made from older source text.
function pendingFields(resource, keys, { missingOnly = false } = {}) {
  const pending = [];
  for (const key of keys) {
    const field = resource.fields[key];
    if (!field || !field.source.trim()) continue;
    if (!field.translation.trim()) pending.push({ ...field, status: 'missing' });
    else if (field.outdated && !missingOnly) pending.push({ ...field, status: 'outdated' });
  }
  return pending;
}

// Pages through every resource of a type and keeps those with pending fields.
async function findPending(client, { type = 'products', locale, keys, limit = Infinity, missingOnly = false }) {
  const spec = TYPES[type];
  const wanted = keys || spec.keys;
  const found = [];
  let scanned = 0;
  let after = null;
  for (;;) {
    const data = await client.query(RESOURCES_QUERY, { first: PAGE_SIZE, after, type: spec.resourceType, locale });
    const page = data.translatableResources;
    for (const node of page.nodes) {
      scanned += 1;
      const resource = toResource(node);
      const pending = pendingFields(resource, wanted, { missingOnly });
      if (pending.length) found.push({ resource, pending });
      if (found.length >= limit) return { found, scanned };
    }
    if (!page.pageInfo.hasNextPage) return { found, scanned };
    after = page.pageInfo.endCursor;
  }
}

// Map of resource id -> resource, for the live check before writing.
async function fetchByIds(client, ids, locale) {
  const live = new Map();
  for (let i = 0; i < ids.length; i += PAGE_SIZE) {
    const batch = ids.slice(i, i + PAGE_SIZE);
    const data = await client.query(RESOURCES_BY_ID_QUERY, { first: batch.length, ids: batch, locale });
    for (const node of data.translatableResourcesByIds.nodes) live.set(node.resourceId, toResource(node));
  }
  return live;
}

async function registerTranslations(client, resourceId, translations) {
  const data = await client.query(REGISTER_MUTATION, { resourceId, translations });
  const errors = data.translationsRegister.userErrors || [];
  if (errors.length) throw new Error(errors.map((e) => e.message).join('; '));
}

module.exports = {
  TYPES,
  fetchLocales,
  requireTargetLocale,
  toResource,
  pendingFields,
  findPending,
  fetchByIds,
  registerTranslations,
};

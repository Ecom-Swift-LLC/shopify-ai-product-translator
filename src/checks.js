'use strict';

// Pure checks that compare a translation with its source text. Errors block `apply`;
// warnings are written to the notes column for the reviewer.

// Attributes whose values are human language and may legitimately be translated.
const TEXT_ATTRIBUTES = new Set(['alt', 'title', 'aria-label', 'placeholder']);

const LIMITS = { title: 255 };
const SOFT_LIMITS = { meta_title: 70, meta_description: 160 };

const TAG = /<\/?[a-zA-Z][^\s/>]*(?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?|\s*\/(?!>))*\s*\/?>/g;
const ATTRIBUTE = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const LIQUID = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;
const URL_PATTERN = /https?:\/\/[^\s"'<>()]+[^\s"'<>().,;:!?]/g;

// One canonical string per tag: name plus attributes, ignoring attribute order and the
// values of human-language attributes. An added, removed or altered tag changes the list.
function tagSignatures(html) {
  return (String(html).match(TAG) || []).map((tag) => {
    const closing = tag.startsWith('</');
    const name = /^<\/?([^\s/>]+)/.exec(tag)[1];
    const body = tag.slice(name.length + (closing ? 2 : 1), -1);
    const attributes = [];
    for (const match of body.matchAll(ATTRIBUTE)) {
      const key = match[1].toLowerCase();
      const value = match[2] ?? match[3] ?? match[4] ?? '';
      attributes.push(TEXT_ATTRIBUTES.has(key) ? key : `${key}=${JSON.stringify(value)}`);
    }
    return `<${closing ? '/' : ''}${name.toLowerCase()}${attributes.sort().map((a) => ` ${a}`).join('')}>`;
  });
}

const matches = (text, pattern) => String(text).match(pattern) || [];

// Items in `a` that are not matched one-for-one in `b`.
function difference(a, b) {
  const left = new Map();
  for (const item of b) left.set(item, (left.get(item) || 0) + 1);
  return a.filter((item) => {
    const n = left.get(item) || 0;
    if (n) left.set(item, n - 1);
    return !n;
  });
}

function compare(label, source, target) {
  const lost = difference(source, target);
  const added = difference(target, source);
  const parts = [];
  if (lost.length) parts.push(`missing ${lost.slice(0, 3).join(' ')}`);
  if (added.length) parts.push(`unexpected ${added.slice(0, 3).join(' ')}`);
  return parts.length ? `${label} changed: ${parts.join('; ')}` : null;
}

const visibleText = (html) => String(html).replace(TAG, ' ').replace(LIQUID, ' ').replace(/&#?\w+;/g, ' ');

// Digits only, sorted, so that 1,500.50 and 1.500,50 compare equal.
const digits = (html) => matches(visibleText(html), /[0-9]/g).sort().join('');

// A "<" that starts something tag-like but did not parse as a tag, for example an unclosed tag.
const strayMarkup = (html) => matches(String(html).replace(TAG, ''), /<[a-zA-Z!/?]/g).length;

function checkTranslation(key, source, translation, { keep = [] } = {}) {
  const errors = [];
  const warnings = [];
  const text = String(translation || '');
  if (!text.trim()) return { errors: ['The translation is empty.'], warnings };

  const tags = compare('HTML', tagSignatures(source), tagSignatures(text));
  if (tags) errors.push(tags);
  if (strayMarkup(text) > strayMarkup(source)) errors.push('HTML changed: unfinished or unrecognised markup.');
  const liquid = compare('Liquid', matches(source, LIQUID), matches(text, LIQUID));
  if (liquid) errors.push(liquid);
  if (LIMITS[key] && text.length > LIMITS[key]) errors.push(`Longer than ${LIMITS[key]} characters.`);

  const urls = compare('Links in text', matches(visibleText(source), URL_PATTERN), matches(visibleText(text), URL_PATTERN));
  if (urls) warnings.push(urls);
  if (digits(source) !== digits(text)) warnings.push('Numbers differ from the source.');
  for (const term of keep) {
    if (String(source).includes(term) && !text.includes(term)) warnings.push(`Kept name "${term}" is missing.`);
  }
  if (SOFT_LIMITS[key] && text.length > SOFT_LIMITS[key]) {
    warnings.push(`${text.length} characters; search results may cut it off after about ${SOFT_LIMITS[key]}.`);
  }
  if (text.trim() === String(source).trim() && /\p{L}{3}/u.test(visibleText(source))) {
    warnings.push('Identical to the source text.');
  }
  return { errors, warnings };
}

module.exports = { checkTranslation, tagSignatures, SOFT_LIMITS };

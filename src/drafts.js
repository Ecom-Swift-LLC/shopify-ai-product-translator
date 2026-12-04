'use strict';

const { parseCsv, toCsv } = require('./csv');
const { checkTranslation } = require('./checks');

const COLUMNS = [
  'resource_id',
  'resource_title',
  'locale',
  'key',
  'status',
  'source_digest',
  'source',
  'current_translation',
  'proposed_translation',
  'notes',
  'approve',
];

const REQUIRED = ['resource_id', 'locale', 'key', 'source_digest', 'current_translation', 'proposed_translation', 'approve'];
const APPROVED = new Set(['y', 'yes', 'x', 'true', '1', 'approve', 'approved']);

// Spreadsheets run a cell that starts with = + - @ as a formula. Store content and model
// text are untrusted, so those cells get an apostrophe, which is removed again on read.
const inert = (value) => {
  const text = String(value || '');
  return /^'*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
};
const revive = (value) => (/^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value);

// Spreadsheet programs rewrite line endings, so compare text without them mattering.
const normalize = (value) => String(value || '').replace(/\r\n?/g, '\n').trim();

function draftsToCsv(rows) {
  return toCsv([
    COLUMNS,
    ...rows.map((row) => [
      row.resourceId,
      inert(row.resourceTitle),
      row.locale,
      row.key,
      row.status,
      row.digest,
      inert(row.source),
      inert(row.current),
      inert(row.proposed),
      inert(row.notes),
      '',
    ]),
  ]);
}

function notesFor({ errors, warnings }) {
  return [...errors.map((e) => `error: ${e}`), ...warnings.map((w) => `check: ${w}`)].join(' | ');
}

// Reads a reviewed drafts CSV. Returns { rows, error }, where each row keeps its row number
// as a spreadsheet shows it (the header is row 1).
function parseDraftsCsv(text) {
  const table = parseCsv(text);
  if (!table.length) return { rows: [], error: 'The file is empty.' };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) return { rows: [], error: `Missing column(s): ${missing.join(', ')}.` };
  const rows = table.slice(1).map((cols, index) => {
    const row = { line: index + 2 };
    header.forEach((name, i) => {
      row[name] = revive(cols[i] || '').trim();
    });
    return row;
  });
  return { rows, error: null };
}

const isApproved = (row) => APPROVED.has(String(row.approve || '').trim().toLowerCase());

// Pure: decides what `apply` would do with each approved row, against the live store.
// `live` maps "locale|resource id" -> resource.
function planApply(rows, live, { force = false } = {}) {
  const plan = { update: [], skip: [], invalid: [] };
  const seen = new Set();
  for (const row of rows.filter(isApproved)) {
    const base = { line: row.line, label: `${row.resource_title || row.resource_id || '(no id)'} [${row.locale} ${row.key}]` };
    const invalid = (reason) => plan.invalid.push({ ...base, reason });
    const skip = (reason) => plan.skip.push({ ...base, reason });
    const id = `${row.locale}|${row.resource_id}|${row.key}`;
    const resource = live.get(`${row.locale}|${row.resource_id}`);
    const field = resource && resource.fields[row.key];

    if (!row.resource_id || !row.locale || !row.key) invalid('resource_id, locale and key are all required.');
    else if (!row.proposed_translation) invalid('Approved, but proposed_translation is empty.');
    else if (!resource) invalid('Not found in the store (deleted, or the id is wrong).');
    else if (!field) invalid(`The store has no translatable field "${row.key}" here.`);
    else if (seen.has(id)) invalid('This field is approved on more than one row.');
    else {
      seen.add(id);
      // The source text moved on: this translation describes text that no longer exists.
      if (field.digest !== row.source_digest) skip('Source text changed since this draft was made. Draft it again.');
      else if (!field.outdated && normalize(field.translation) === normalize(row.proposed_translation)) skip('Already set in the store.');
      // Someone translated or edited this field after the draft was made. Keep theirs.
      else if (!force && normalize(field.translation) !== normalize(row.current_translation)) {
        skip('Translation changed in the store since this draft was made. Pass --force to overwrite it.');
      } else {
        // Checked again here because the reviewer may have edited the text.
        const { errors } = checkTranslation(row.key, field.source, row.proposed_translation);
        if (errors.length) invalid(errors.join(' '));
        else {
          plan.update.push({
            ...base,
            resourceId: row.resource_id,
            locale: row.locale,
            key: row.key,
            value: row.proposed_translation,
            digest: field.digest,
          });
        }
      }
    }
  }
  return plan;
}

// One mutation per resource and locale.
function groupUpdates(updates) {
  const groups = new Map();
  for (const item of updates) {
    const id = `${item.locale}|${item.resourceId}`;
    if (!groups.has(id)) groups.set(id, { resourceId: item.resourceId, items: [] });
    groups.get(id).items.push(item);
  }
  return [...groups.values()];
}

module.exports = { COLUMNS, draftsToCsv, notesFor, parseDraftsCsv, planApply, groupUpdates, isApproved, inert, revive };

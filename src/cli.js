'use strict';

const fs = require('fs');
const { ShopifyGraphQLClient } = require('./graphql-client');
const { TYPES, fetchLocales, requireTargetLocale, findPending, fetchByIds, registerTranslations } = require('./resources');
const { translateFields, DEFAULT_MODEL } = require('./ai');
const { checkTranslation } = require('./checks');
const { draftsToCsv, notesFor, parseDraftsCsv, planApply, groupUpdates, isApproved } = require('./drafts');
const pkg = require('../package.json');

const HELP = `sapt - find untranslated Shopify products and collections and draft translations for review

Usage:
  sapt locales
  sapt audit --locale <code> [--type <type>] [--keys <list>] [--limit <n>] [--missing-only] [--json]
  sapt draft --locale <code> --out <drafts.csv> [--type <type>] [--keys <list>] [--limit <n>]
             [--missing-only] [--keep <names>] [--tone <text>] [--model <id>] [--no-fallback]
  sapt apply <drafts.csv> [--write] [--force]
  sapt --help | --version

Commands:
  locales  List the store's languages. Read-only.
  audit    Report missing and outdated translations. Read-only, no AI.
  draft    Have Claude translate those fields into a review CSV. Nothing in the store changes.
  apply    Register the rows you marked "yes" in the approve column.
           Dry run unless --write is given.

Options:
  --locale <code>   Target language, for example fr or pt-BR (see: sapt locales)
  --type <type>     ${Object.keys(TYPES).join(' or ')} (default products)
  --keys <list>     Comma-separated fields, for example title,body_html
  --limit <n>       audit, draft: stop after n items that need work
  --missing-only    audit, draft: leave outdated translations alone
  --keep <names>    draft: comma-separated names that must not be translated
  --tone <text>     draft: tone of voice, for example "informal, address the reader as tu"
  --out <file>      draft: CSV file to write
  --model <id>      draft: Claude model (default ${DEFAULT_MODEL})
  --no-fallback     draft: do not use the server-side refusal fallback
  --json            audit: machine-readable report
  --write           apply: actually update the store
  --force           apply: overwrite a translation that changed since the draft was made

Environment:
  SHOPIFY_STORE_DOMAIN        my-store.myshopify.com
  SHOPIFY_ADMIN_ACCESS_TOKEN  Admin API token (see README for scopes)
  ANTHROPIC_API_KEY           Claude API key (draft only)
`;

const VALUED = new Set(['locale', 'type', 'keys', 'limit', 'out', 'model', 'keep', 'tone']);
const SWITCHES = new Set(['json', 'missing-only', 'no-fallback', 'write', 'force', 'help', 'version']);

// Unknown options are an error, so a typo such as --wrte never silently changes what runs.
function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      args._.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (VALUED.has(name)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
      args.flags[name] = value;
      i += 1;
    } else if (SWITCHES.has(name)) {
      args.flags[name] = true;
    } else {
      throw new Error(`Unknown option --${name}. Run sapt --help.`);
    }
  }
  return args;
}

const splitList = (value) => String(value || '').split(',').map((v) => v.trim()).filter(Boolean);

// The options audit and draft share.
function scope(args) {
  if (!args.flags.locale) throw new Error('--locale is required, for example --locale fr');
  const type = args.flags.type || 'products';
  if (!Object.hasOwn(TYPES, type)) throw new Error(`--type must be one of: ${Object.keys(TYPES).join(', ')}`);
  const keys = args.flags.keys ? splitList(args.flags.keys) : TYPES[type].keys;
  const unknown = keys.filter((k) => !TYPES[type].keys.includes(k));
  if (unknown.length) {
    throw new Error(`Unsupported field(s) for ${type}: ${unknown.join(', ')}. Use: ${TYPES[type].keys.join(', ')}.`);
  }
  let limit = Infinity;
  if (args.flags.limit !== undefined) {
    limit = Number(args.flags.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number');
  }
  return { type, keys, limit, missingOnly: Boolean(args.flags['missing-only']) };
}

function shopifyClientFromEnv(env) {
  if (!env.SHOPIFY_STORE_DOMAIN || !env.SHOPIFY_ADMIN_ACCESS_TOKEN) {
    throw new Error('Set SHOPIFY_STORE_DOMAIN and SHOPIFY_ADMIN_ACCESS_TOKEN first (see README).');
  }
  return new ShopifyGraphQLClient({ shop: env.SHOPIFY_STORE_DOMAIN, accessToken: env.SHOPIFY_ADMIN_ACCESS_TOKEN });
}

function anthropicClientFromEnv() {
  // Loaded only for `draft`, so the other commands work without any AI credentials.
  const Anthropic = require('@anthropic-ai/sdk');
  const AnthropicClient = Anthropic.default || Anthropic;
  return new AnthropicClient();
}

async function runLocales(args, deps) {
  const shopify = deps.shopify || shopifyClientFromEnv(deps.env);
  for (const l of await fetchLocales(shopify)) {
    let state = l.published ? 'published' : 'unpublished';
    if (l.primary) state = 'primary';
    deps.out(`${l.locale.padEnd(8)} ${l.name.padEnd(24)} ${state}\n`);
  }
  return 0;
}

async function runAudit(args, deps) {
  const options = scope(args);
  const shopify = deps.shopify || shopifyClientFromEnv(deps.env);
  const locale = await requireTargetLocale(shopify, args.flags.locale);
  const { found, scanned } = await findPending(shopify, { ...options, locale: locale.locale });
  const totals = {};
  for (const { pending } of found) {
    for (const f of pending) {
      totals[f.key] = totals[f.key] || { missing: 0, outdated: 0 };
      totals[f.key][f.status] += 1;
    }
  }
  if (args.flags.json) {
    deps.out(`${JSON.stringify({
      locale: locale.locale,
      type: options.type,
      scanned,
      totals,
      items: found.map(({ resource, pending }) => ({
        id: resource.id,
        title: resource.title,
        fields: pending.map((f) => ({ key: f.key, status: f.status })),
      })),
    }, null, 2)}\n`);
  } else {
    deps.out(`Scanned ${scanned} of your ${options.type} for ${locale.name} (${locale.locale}): ${found.length} need work.\n`);
    for (const key of options.keys.filter((k) => totals[k])) {
      deps.out(`  ${key.padEnd(18)} ${totals[key].missing} missing, ${totals[key].outdated} outdated\n`);
    }
  }
  return found.length ? 1 : 0;
}

async function runDraft(args, deps) {
  const options = scope(args);
  const outPath = args.flags.out;
  if (!outPath) throw new Error('draft needs --out <file.csv>');
  const shopify = deps.shopify || shopifyClientFromEnv(deps.env);
  const anthropic = deps.anthropic || anthropicClientFromEnv();
  const locale = await requireTargetLocale(shopify, args.flags.locale);
  const { found } = await findPending(shopify, { ...options, locale: locale.locale });
  if (!found.length) {
    deps.out(`Nothing to draft: no matching field needs a ${locale.locale} translation.\n`);
    return 0;
  }

  const keep = splitList(args.flags.keep);
  const ai = { model: args.flags.model || DEFAULT_MODEL, fallback: !args.flags['no-fallback'], keep, tone: args.flags.tone };
  const rows = [];
  let failed = 0;
  for (const [index, { resource, pending }] of found.entries()) {
    deps.err(`Translating ${index + 1}/${found.length}: ${resource.title}\n`);
    let translated = null;
    let problem = '';
    try {
      translated = await translateFields(anthropic, pending, locale, ai);
    } catch (err) {
      failed += 1;
      problem = `not drafted: ${err.message}`;
    }
    for (const field of pending) {
      const proposed = translated ? translated[field.key] : '';
      rows.push({
        resourceId: resource.id,
        resourceTitle: resource.title,
        locale: locale.locale,
        key: field.key,
        status: field.status,
        digest: field.digest,
        source: field.source,
        current: field.translation,
        proposed,
        notes: translated ? notesFor(checkTranslation(field.key, field.source, proposed, { keep })) : problem,
      });
    }
    // Save after every item, so an interrupted run keeps the work already paid for.
    deps.writeFile(outPath, draftsToCsv(rows));
  }

  const flagged = rows.filter((r) => r.notes).length;
  deps.out(`Wrote ${rows.length} field(s) to ${outPath}: ${flagged} with notes${failed ? `, ${failed} item(s) could not be drafted` : ''}.\n`);
  deps.out(`Review the file, put "yes" in the approve column, then run: sapt apply ${outPath}\n`);
  return failed ? 1 : 0;
}

async function runApply(args, deps) {
  const file = args._[1];
  if (!file) throw new Error('apply needs a drafts CSV file');
  const { rows, error } = parseDraftsCsv(deps.readFile(file));
  if (error) throw new Error(error);
  const approved = rows.filter(isApproved);
  if (!approved.length) {
    deps.out('No approved rows. Put "yes" in the approve column for the rows you want to apply.\n');
    return 0;
  }

  const shopify = deps.shopify || shopifyClientFromEnv(deps.env);
  const live = new Map();
  for (const code of new Set(approved.map((r) => r.locale).filter(Boolean))) {
    await requireTargetLocale(shopify, code);
    const ids = [...new Set(approved.filter((r) => r.locale === code).map((r) => r.resource_id).filter(Boolean))];
    for (const [id, resource] of await fetchByIds(shopify, ids, code)) live.set(`${code}|${id}`, resource);
  }
  const plan = planApply(rows, live, { force: Boolean(args.flags.force) });

  for (const item of plan.invalid) deps.out(`  invalid  row ${item.line}  ${item.label}: ${item.reason}\n`);
  for (const item of plan.skip) deps.out(`  skip     row ${item.line}  ${item.label}: ${item.reason}\n`);

  if (!args.flags.write) {
    for (const item of plan.update) deps.out(`  update   row ${item.line}  ${item.label}\n`);
    deps.out(`Dry run: ${plan.update.length} to update, ${plan.skip.length} skipped, ${plan.invalid.length} invalid. Add --write to apply.\n`);
    return plan.invalid.length ? 1 : 0;
  }

  let updated = 0;
  let failed = 0;
  for (const group of groupUpdates(plan.update)) {
    try {
      await registerTranslations(shopify, group.resourceId, group.items.map((i) => ({
        locale: i.locale,
        key: i.key,
        value: i.value,
        translatableContentDigest: i.digest,
      })));
      updated += group.items.length;
      for (const item of group.items) deps.out(`  updated  row ${item.line}  ${item.label}\n`);
    } catch (err) {
      failed += group.items.length;
      for (const item of group.items) deps.out(`  failed   row ${item.line}  ${item.label}: ${err.message}\n`);
    }
  }
  deps.out(`Updated ${updated}, failed ${failed}, skipped ${plan.skip.length}, invalid ${plan.invalid.length}.\n`);
  return failed || plan.invalid.length ? 1 : 0;
}

const COMMANDS = new Map([['locales', runLocales], ['audit', runAudit], ['draft', runDraft], ['apply', runApply]]);

async function run(argv, overrides = {}) {
  const deps = {
    env: process.env,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    readFile: (path) => fs.readFileSync(path, 'utf8'),
    // A byte-order mark makes spreadsheet programs read accented and non-Latin text as UTF-8.
    writeFile: (path, text) => fs.writeFileSync(path, `﻿${text}`),
    ...overrides,
  };
  const args = parseArgs(argv);
  const command = args._[0];
  if (args.flags.version) {
    deps.out(`${pkg.version}\n`);
    return 0;
  }
  if (!command || args.flags.help || command === 'help') {
    deps.out(HELP);
    return 0;
  }
  if (!COMMANDS.has(command)) throw new Error(`Unknown command "${command}". Run sapt --help.`);
  return COMMANDS.get(command)(args, deps);
}

module.exports = { run, parseArgs };

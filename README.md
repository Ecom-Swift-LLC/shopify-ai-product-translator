# shopify-ai-product-translator

Find the Shopify products and collections that are missing a translation or carry an outdated one, have Claude draft them into a CSV you review, then register only the rows you approved.

We built this because a second language is rarely finished: new products arrive untranslated, edited descriptions leave the old translation behind, and nobody notices until a shopper does. Pasting descriptions into a translator by hand also tends to break the HTML. Here the gaps are found for you, every draft is checked against its source, and nothing is published without a yes.

**Free audit for your own store while you're here:** [audit.ecomswiftllc.com](https://audit.ecomswiftllc.com/?utm_source=github&utm_medium=repo&utm_campaign=shopify-ai-product-translator) checks SEO, speed, CRO and AI visibility in one pass.

## Example

`sapt audit` is read-only and needs no AI key. The output below comes from a two-product sample catalog:

```
$ sapt audit --locale fr
Scanned 2 of your products for French (fr): 2 need work.
  title              2 missing, 0 outdated
  body_html          2 missing, 0 outdated
```

Draft the translations into a CSV:

```
$ sapt draft --locale fr --out drafts.csv
Translating 1/2: Canvas Tote Bag
Translating 2/2: Market Tote
Wrote 4 field(s) to drafts.csv: 1 with notes.
Review the file, put "yes" in the approve column, then run: sapt apply drafts.csv
```

One row was flagged: the source says the bag holds 12 kg and the draft says 10 kg, so the notes column reads `check: Numbers differ from the source.` Approve the other three and preview:

```
$ sapt apply drafts.csv
  update   row 2  Canvas Tote Bag [fr title]
  update   row 3  Canvas Tote Bag [fr body_html]
  update   row 4  Market Tote [fr title]
Dry run: 3 to update, 0 skipped, 0 invalid. Add --write to apply.
```

[`examples/drafts.sample.csv`](examples/drafts.sample.csv) shows the file layout.

## Features

- **Gap audit, no AI needed.** Counts missing and outdated translations per field. Exit code `1` when any are found, so it works as a cron or CI check.
- **Products and collections.** Title, description, product type (products), SEO title and SEO description.
- **One request per item,** so a product's title, description and SEO text use the same wording.
- **HTML and Liquid are checked, not trusted.** A draft that adds, drops or alters a tag, a link, an attribute or a Liquid expression is marked `error` and cannot be applied. Translated `alt`, `title`, `aria-label` and `placeholder` values are allowed.
- **Review hints.** Changed numbers or links in text, missing brand names, long SEO text and untranslated copies are noted as `check`.
- **Brand names and tone.** `--keep "Acme,TrailCore"` protects names; `--tone "informal"` sets the voice.
- **A human approves every change.** `apply` touches only rows with `yes` in the `approve` column, and checks your edits again first.
- **Dry run by default.** Nothing is written until you add `--write`.
- **No stale writes.** If the source text changed after drafting, the row is skipped. If someone else changed the translation, it is skipped unless you pass `--force`.
- **Spreadsheet-safe.** The CSV is written as UTF-8 with a byte-order mark, and cells that would run as formulas are guarded.
- **Built for real catalogs.** Paginates the whole store, retries HTTP 429, 5xx and `THROTTLED` responses, and saves the CSV after every item. Tests run with `node --test`, including one that checks the request the Anthropic SDK actually sends.

## Installation

```bash
npm install -g github:Ecom-Swift-LLC/shopify-ai-product-translator
sapt --help
```

Or from a clone:

```bash
git clone https://github.com/Ecom-Swift-LLC/shopify-ai-product-translator.git
cd shopify-ai-product-translator
npm install
node bin/sapt.js --help
```

Requires Node.js 18+. The only dependency is the official Anthropic SDK (`@anthropic-ai/sdk`), used by `draft`.

### Credentials

You need an Admin API access token for your store, from a custom app with these scopes:

| Scope | Needed for |
| --- | --- |
| `read_locales` | every command, to list the store's languages |
| `read_translations` | `audit`, `draft`, `apply` |
| `write_translations` | `apply --write` |

The target language must already be added to the store. For `draft`, create an API key in the [Claude Console](https://platform.claude.com/).

```bash
export SHOPIFY_STORE_DOMAIN=my-store.myshopify.com
export SHOPIFY_ADMIN_ACCESS_TOKEN=shpat_xxxxxxxxxxxxxxxxxxxxxxxxxxxx
export ANTHROPIC_API_KEY=sk-ant-xxxxxxxx      # draft only
```

## Usage

```
sapt locales
sapt audit --locale <code> [--type <type>] [--keys <list>] [--limit <n>] [--missing-only] [--json]
sapt draft --locale <code> --out <drafts.csv> [--type <type>] [--keys <list>] [--limit <n>]
           [--missing-only] [--keep <names>] [--tone <text>] [--model <id>] [--no-fallback]
sapt apply <drafts.csv> [--write] [--force]
```

| Option | Command | What it does |
| --- | --- | --- |
| `--locale` | audit, draft | Target language code as `sapt locales` prints it |
| `--type` | audit, draft | `products` (default) or `collections` |
| `--keys` | audit, draft | Limit the fields, for example `title,body_html` |
| `--limit` | audit, draft | Stop after this many items that need work |
| `--missing-only` | audit, draft | Leave outdated translations alone |
| `--keep` | draft | Comma-separated names that must stay untranslated |
| `--tone` | draft | Tone of voice, in your own words |
| `--model` | draft | Claude model id, default `claude-opus-5-5` |
| `--no-fallback` | draft | Turn off the server-side refusal fallback |
| `--json` | audit | Machine-readable report |
| `--write` | apply | Actually update the store |
| `--force` | apply | Overwrite a translation that changed since the draft |

Start with `sapt draft --locale fr --out drafts.csv --limit 10`, read the drafts, adjust `--keep` and `--tone`, then run the rest.

If a language is already published, an applied translation is visible to shoppers straight away. If it is unpublished, you can preview it before you publish.

### Cost and privacy

`draft` makes one Claude request per product or collection. `locales`, `audit` and `apply` make none. Check current prices on [Anthropic's pricing page](https://www.anthropic.com/pricing); `--model claude-sonnet-5-5` or `--model claude-haiku-5-5` costs less than the default.

`draft` sends the text of the fields being translated to Anthropic, plus your `--keep` names and `--tone`. It sends no customer or order data.

### As a library

```js
const Anthropic = require('@anthropic-ai/sdk');
const {
  ShopifyGraphQLClient,
  requireTargetLocale,
  findPending,
  translateFields,
  checkTranslation,
} = require('shopify-ai-product-translator');

async function main() {
  const shopify = new ShopifyGraphQLClient({
    shop: process.env.SHOPIFY_STORE_DOMAIN,
    accessToken: process.env.SHOPIFY_ADMIN_ACCESS_TOKEN,
  });
  const anthropic = new (Anthropic.default || Anthropic)();
  const locale = await requireTargetLocale(shopify, 'fr');
  const { found } = await findPending(shopify, { locale: locale.locale, limit: 3 });

  for (const { resource, pending } of found) {
    const translated = await translateFields(anthropic, pending, locale);
    for (const field of pending) {
      console.log(resource.title, field.key, checkTranslation(field.key, field.source, translated[field.key]));
    }
  }
}

main();
```

## What it does NOT do

- **Doesn't judge translation quality.** The checks cover structure, numbers, links and names. They cannot tell whether the French reads well. Have someone who speaks the language review it.
- **Doesn't translate URL handles,** because changing them changes storefront URLs.
- **Doesn't translate theme text, pages, blog posts, menus, option names, variants or metafields.** Products and collections only.
- **Doesn't handle market-specific translations.** It reads and writes the shop-wide translation for a language.
- **Doesn't convert currencies or units.**
- **Doesn't translate very long items.** More than 20,000 characters of source text in one item is reported, not truncated. Spreadsheet programs also limit how much a single cell can hold.
- **Doesn't coordinate with translation apps.** If an app manages your translations, check how it treats changes made through the API before you write.
- **Is tested against a mock Shopify client, not against your catalog.** The GraphQL operations were validated against the 2026-07 Admin API schema.

## FAQ

**Doesn't Shopify already offer automatic translation?**
Shopify's own Translate & Adapt app can auto-translate and is the simplest choice for many stores. This tool is for people who want to work from the command line, review in a file, choose the wording rules, and keep a record of what changed.

**What counts as outdated?**
Shopify marks a translation as outdated when the source text changed after it was registered. Those rows have `outdated` in the `status` column, with the old translation beside the new draft.

**Can I fix a draft by hand?**
Yes. Edit `proposed_translation`. The HTML and Liquid checks run again at `apply`.

**Can I undo a change?**
Keep the CSV. `current_translation` holds what was there before. A translation that did not exist before has to be removed in the Shopify admin.

**Not sure your store is ready to sell in another language?** The [free store audit](https://audit.ecomswiftllc.com/?utm_source=github&utm_medium=repo&utm_campaign=shopify-ai-product-translator) is a quick way to find SEO and conversion problems before you send new traffic to it, and [our free Shopify tools](https://www.ecomswiftllc.com/free-tools) cover more of the checklist.

## Related Shopify tools

- [`shopify-theme-locale-validator`](https://github.com/Ecom-Swift-LLC/shopify-theme-locale-validator) — checks a theme's locale files for missing keys and broken placeholders.
- [`shopify-ai-seo-meta-writer`](https://github.com/Ecom-Swift-LLC/shopify-ai-seo-meta-writer) — the same draft, review and apply workflow for SEO titles and meta descriptions.
- [`shopify-ai-alt-text-writer`](https://github.com/Ecom-Swift-LLC/shopify-ai-alt-text-writer) — the same workflow for product image alt text.
- [`shopify-ai-product-categorizer`](https://github.com/EcomswiftLLC/shopify-ai-product-categorizer) — files uncategorized products into Shopify's taxonomy.
- [`shopify-ai-shopping-readiness`](https://github.com/Ecom-Swift-LLC/shopify-ai-shopping-readiness) — audits how ready your product data is for AI shopping agents.

## Contributing

Issues and pull requests are welcome, especially examples of markup that the checks get wrong.

```bash
npm install
npm test
```

## Roadmap

- Pages and blog posts.
- A glossary file with required translations for chosen terms.
- Market-specific translations.

## License

MIT © Ecom Swift LLC

## Need help?

This project is maintained by **Ecom Swift LLC**, a Shopify Partner.

- 🛍️ Shopify Partner Directory: https://www.shopify.com/partners/directory/partner/waowy
- ✉️ Email: support@ecomswiftllc.com
- 💬 WhatsApp: https://wa.me/16312511767

---

Selling in more than one language and want it done properly? [Get a free store audit](https://audit.ecomswiftllc.com/?utm_source=github&utm_medium=repo&utm_campaign=shopify-ai-product-translator) (SEO, speed, CRO, AI visibility) or browse our other [free Shopify tools](https://www.ecomswiftllc.com/free-tools). We're **Ecom Swift LLC**, a Shopify Partner Agency — [www.ecomswiftllc.com](https://www.ecomswiftllc.com).

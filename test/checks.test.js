'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkTranslation, tagSignatures } = require('../src/checks');

const SOURCE = '<p class="lead">Save time with <a href="https://example.com/guide">our guide</a>.<br/><img src="a.jpg" alt="Blue bag"></p>';

test('a faithful translation passes, including a translated alt text', () => {
  const french = '<p class="lead">Gagnez du temps avec <a href="https://example.com/guide">notre guide</a>.<br/><img alt="Sac bleu" src="a.jpg"></p>';
  assert.deepEqual(checkTranslation('body_html', SOURCE, french), { errors: [], warnings: [] });
});

test('a changed link is an error', () => {
  const { errors } = checkTranslation('body_html', SOURCE, SOURCE.replace('example.com/guide', 'evil.test'));
  assert.match(errors[0], /^HTML changed/);
});

test('an added event handler or script is an error', () => {
  assert.equal(checkTranslation('body_html', '<p>Hi</p>', '<p onclick="x()">Salut</p>').errors.length, 1);
  assert.equal(checkTranslation('title', 'Bag', 'Sac<script>x()</script>').errors.length, 1);
});

test('a dropped tag and an unfinished tag are errors', () => {
  assert.match(checkTranslation('body_html', '<p><em>Soft</em></p>', '<p>Doux</p>').errors[0], /missing <em>/);
  assert.match(checkTranslation('body_html', '<p>Soft</p>', '<p>Doux</p><img src=x onerror=y').errors.join(' '), /unfinished/);
});

test('a "<" used as "less than" is not mistaken for markup', () => {
  assert.deepEqual(checkTranslation('title', 'Weight < 2 kg', 'Poids < 2 kg').errors, []);
});

test('Liquid must survive unchanged', () => {
  const { errors } = checkTranslation('body_html', 'Hello {{ customer.first_name }}', 'Bonjour {{ client.prenom }}');
  assert.match(errors[0], /^Liquid changed/);
});

test('an empty translation and an over-long title are errors', () => {
  assert.deepEqual(checkTranslation('title', 'Bag', '  ').errors, ['The translation is empty.']);
  assert.match(checkTranslation('title', 'Bag', 'x'.repeat(256)).errors[0], /255/);
});

test('changed numbers are flagged, but decimal separators are not', () => {
  assert.deepEqual(checkTranslation('title', 'Bottle 1,500.5 ml', 'Flasche 1.500,5 ml').warnings, []);
  assert.deepEqual(checkTranslation('title', 'Pack of 12', 'Lot de 10').warnings, ['Numbers differ from the source.']);
});

test('kept names, long meta text and untranslated copies are flagged', () => {
  assert.match(checkTranslation('title', 'Acme Trail Bag', 'Sac de randonnée', { keep: ['Acme'] }).warnings[0], /"Acme" is missing/);
  assert.match(checkTranslation('meta_title', 'Bag', 'm'.repeat(71)).warnings[0], /71 characters/);
  assert.deepEqual(checkTranslation('title', 'Canvas bag', 'Canvas bag').warnings, ['Identical to the source text.']);
});

test('tag signatures ignore attribute order and letter case of names', () => {
  assert.deepEqual(tagSignatures('<A HREF="/x" rel="y">'), tagSignatures('<a rel="y" href="/x">'));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORDS, pickLang } from './i18n.js';

test('?lang decides first', () => {
  assert.equal(pickLang('?lang=az', ['en-US']), 'az');
  assert.equal(pickLang('?lang=en', ['az-AZ']), 'en');
});

test('an unknown ?lang falls back to the browser', () => {
  assert.equal(pickLang('?lang=fr', ['az-AZ']), 'az');
});

test('the browser: Azerbaijani when one of its languages is', () => {
  assert.equal(pickLang('', ['ru-RU', 'az']), 'az');
  assert.equal(pickLang('', ['AZ-az']), 'az');
  assert.equal(pickLang('', ['en-US', 'tr-TR']), 'en');
});

test('nothing known: English', () => {
  assert.equal(pickLang('', []), 'en');
  assert.equal(pickLang('', [undefined]), 'en');
});

test('both languages have the same words, none empty', () => {
  assert.deepEqual(Object.keys(WORDS.en).sort(), Object.keys(WORDS.az).sort());
  for (const [lang, words] of Object.entries(WORDS)) {
    for (const [key, word] of Object.entries(words)) assert.ok(word.trim(), `${lang}.${key} is empty`);
  }
});

test('the English words have no Azerbaijani letters', () => {
  for (const [key, word] of Object.entries(WORDS.en)) assert.doesNotMatch(word, /[əğıöüşçƏĞİÖÜŞÇ]/, key);
});

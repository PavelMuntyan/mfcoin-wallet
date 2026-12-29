import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const text = require(join(process.env.MFC_TEST_BUILD, 'text.cjs'));
const format = require(join(process.env.MFC_TEST_BUILD, 'format.cjs'));
const api = require(join(process.env.MFC_TEST_BUILD, 'dapp-test-api.cjs'));

// Characters that are not drawn but change what is seen.
const INVISIBLE = {
  'left-to-right mark': '\u200e',
  'right-to-left mark': '\u200f',
  'Arabic letter mark': '\u061c',
  'zero-width space': '\u200b',
  'zero-width non-joiner': '\u200c',
  'zero-width joiner': '\u200d',
  'word joiner': '\u2060',
  'byte order mark': '\ufeff',
  'soft hyphen': '\u00ad',
  'right-to-left override': '\u202e',
  'left-to-right embedding': '\u202a',
  'right-to-left isolate': '\u2067',
  'pop directional isolate': '\u2069',
  'tag character': '\u{e0041}'
};

test('cleanText removes every format character', () => {
  for (const [name, char] of Object.entries(INVISIBLE)) {
    assert.equal(text.cleanText(`in${char}voice${char}.pdf`), 'invoice.pdf', name);
  }
});

test('cleanText turns controls and line breaks into single spaces', () => {
  assert.equal(text.cleanText('a\n\tb\u0085c\u2028d\u2029e   f\u0000g'), 'a b c d e f g');
  assert.equal(text.cleanText('  x  '), 'x');
  assert.equal(text.cleanText(undefined), '');
  assert.equal(text.cleanText('Договор №5 — 契約.pdf'), 'Договор №5 — 契約.pdf');
});

test('tokenText uses the shared cleaner', () => {
  for (const char of Object.values(INVISIBLE)) assert.equal(format.tokenText(`US${char}DT`), 'USDT');
  assert.equal(format.tokenText('US\u202eDT'), text.cleanText('US\u202eDT'));
});

test('document file names lose bidi marks, zero-width characters and soft hyphens', () => {
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  const sha256 = 'a'.repeat(64);
  for (const [name, char] of Object.entries(INVISIBLE)) {
    const parsed = api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256, fileName: `report${char}fdp.exe` });
    assert.equal(parsed.fileName, 'reportfdp.exe', name);
  }
  const onlyInvisible = api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256, fileName: '\u200e\u200b\ufeff\u00ad' });
  assert.equal(onlyInvisible.fileName, 'Unnamed file');
  const long = api.parseSignatureRequest('document', { address: 'x', certificate: uuid, sha256, fileName: `${'a'.repeat(159)} b` });
  assert.equal(long.fileName, 'a'.repeat(159));
  // The signed remark does not depend on the file name.
  assert.equal(api.signatureRemark(onlyInvisible), `MFSIG1:DOC:${uuid}:${sha256}`);
});

test('project links with invisible characters or spaces are refused, not altered', () => {
  assert.doesNotThrow(() => text.assertProjectLinks('https://mf.life/tokens/', '@mfcoin'));
  assert.doesNotThrow(() => text.assertProjectLinks('', ''));
  for (const [name, char] of Object.entries(INVISIBLE)) {
    assert.throws(() => text.assertProjectLinks(`https://mf${char}.life`, ''), /Project website must not contain/, name);
    assert.throws(() => text.assertProjectLinks('', `@mf${char}coin`), /X handle must not contain/, name);
  }
  for (const char of [' ', '\u00a0', '\u2007', '\u3000', '\n', '\t', '\u2028', '\u0000']) {
    assert.throws(() => text.assertProjectLinks(`https://mf.life/${char}x`, ''), /Project website must not contain/);
    assert.throws(() => text.assertProjectLinks('', `@mf${char}`), /X handle must not contain/);
  }
  assert.throws(() => text.assertProjectLinks('http://mf.life', ''), /must start with https:\/\//);
  for (const url of ['https://mf.life@other.example', 'https://mf.life:x@other.example/a', 'https://@other.example', 'https://', 'https://[']) {
    assert.throws(() => text.assertProjectLinks(url, ''), /plain https:\/\/ address/, url);
  }
  assert.doesNotThrow(() => text.assertProjectLinks('https://mf.life/@team?a=b@c', ''));
  assert.throws(() => text.assertProjectLinks('', 'mfcoin'), /must start with @/);
  assert.throws(() => text.assertProjectLinks('', '@'), /must start with @/);
  assert.throws(() => text.assertProjectLinks(`https://${'a'.repeat(250)}`, ''), /too long/);
  assert.throws(() => text.assertProjectLinks('', `@${'a'.repeat(64)}`), /too long/);
});

test('invisible-text check', () => {
  assert.equal(text.hasInvisibleText('https://mf.life'), false);
  assert.equal(text.hasInvisibleText('@мф_коин'), false);
  for (const char of Object.values(INVISIBLE)) assert.equal(text.hasInvisibleText(`a${char}b`), true);
});

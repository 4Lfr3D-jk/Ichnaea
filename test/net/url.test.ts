import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateAuditUrl } from '../../src/net/url.js';

test('URL http et https acceptées', () => {
  assert.equal(validateAuditUrl('https://example.com/').hostname, 'example.com');
  assert.equal(validateAuditUrl('http://example.com/page?x=1').pathname, '/page');
});

test('protocoles non web refusés', () => {
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/', 'data:text/html,hi', 'chrome://settings']) {
    assert.throws(() => validateAuditUrl(u), Error, u);
  }
});

test('URL avec identifiants refusée', () => {
  assert.throws(() => validateAuditUrl('https://user:pass@example.com/'));
});

test('texte qui n’est pas une URL refusé', () => {
  assert.throws(() => validateAuditUrl('example.com'));
});

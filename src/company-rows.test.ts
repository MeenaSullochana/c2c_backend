import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_IMPORT_ROWS, escapeRegex, normalizeKey, prepareImportRows } from './company-rows';

describe('prepareImportRows', () => {
  it('accepts valid rows and trims/collapses whitespace', () => {
    const { valid, errors } = prepareImportRows([
      { bankName: '  HDFC   Bank ', companyName: 'Infosys  Ltd', companyCategory: ' Cat A ' },
    ]);
    assert.equal(errors.length, 0);
    assert.equal(valid[0].bankName, 'HDFC Bank');
    assert.equal(valid[0].companyName, 'Infosys Ltd');
    assert.equal(valid[0].companyCategory, 'Cat A');
    assert.equal(valid[0].bankKey, 'hdfc bank');
  });

  it('reports invalid rows with spreadsheet row numbers (header is row 1)', () => {
    const { valid, errors } = prepareImportRows([
      { bankName: 'HDFC', companyName: 'Acme', companyCategory: 'A' },
      { bankName: '', companyName: 'Acme', companyCategory: 'A' },
      { bankName: 'ICICI', companyName: 'Acme' },
      'not-an-object',
    ]);
    assert.equal(valid.length, 1);
    assert.deepEqual(
      errors.map((item) => item.row),
      [3, 4, 5],
    );
    assert.ok(errors.every((item) => item.message === 'company.row_invalid'));
  });

  it('uses the sheet row number sent by the client when present', () => {
    const { errors } = prepareImportRows([
      { row: 9, bankName: '', companyName: 'Acme', companyCategory: 'A' },
    ]);
    assert.deepEqual(errors, [{ row: 9, message: 'company.row_invalid' }]);
  });

  it('keeps the last occurrence when a bank + company repeats (case-insensitive)', () => {
    const { valid, duplicatesInFile } = prepareImportRows([
      { bankName: 'HDFC', companyName: 'Acme', companyCategory: 'A' },
      { bankName: 'hdfc ', companyName: 'ACME', companyCategory: 'B' },
    ]);
    assert.equal(valid.length, 1);
    assert.equal(valid[0].companyCategory, 'B');
    assert.equal(duplicatesInFile, 1);
  });

  it('treats the same company under different banks as separate rows', () => {
    const { valid } = prepareImportRows([
      { bankName: 'HDFC', companyName: 'Acme', companyCategory: 'A' },
      { bankName: 'ICICI', companyName: 'Acme', companyCategory: 'A' },
    ]);
    assert.equal(valid.length, 2);
  });

  it('rejects over-long values', () => {
    const { valid, errors } = prepareImportRows([
      { bankName: 'x'.repeat(121), companyName: 'Acme', companyCategory: 'A' },
    ]);
    assert.equal(valid.length, 0);
    assert.equal(errors.length, 1);
  });
});

describe('helpers', () => {
  it('normalizeKey ignores case and spacing', () => {
    assert.equal(normalizeKey('  Tata   MOTORS '), 'tata motors');
  });

  it('escapeRegex neutralises regex metacharacters so search cannot inject patterns', () => {
    const pattern = new RegExp(escapeRegex('a.b(c)*'));
    assert.ok(pattern.test('xa.b(c)*y'));
    assert.ok(!pattern.test('aXb(c)'));
  });

  it('exposes a sane import limit', () => {
    assert.ok(MAX_IMPORT_ROWS >= 1000);
  });
});

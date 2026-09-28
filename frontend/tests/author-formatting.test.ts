import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseAuthors, formatAuthors, formatAllAuthors } from '../src/lib/api.ts';

describe('Author Parsing and Formatting Automated Tests', () => {

  describe('parseAuthors()', () => {
    it('should parse single author', () => {
      assert.deepEqual(parseAuthors('Abogo Boga'), ['Abogo Boga']);
    });

    it('should parse multiple authors separated by comma', () => {
      assert.deepEqual(
        parseAuthors('Abogo Boga, Kukik Kukuk'),
        ['Abogo Boga', 'Kukik Kukuk']
      );
    });

    it('should parse authors with academic degrees without separating degrees into distinct authors', () => {
      const input = 'Asrofi, S.Pd., M.Pd, Ritchie Lucky Prabowo, S.Psi., M.M.';
      const result = parseAuthors(input);
      assert.deepEqual(result, [
        'Asrofi, S.Pd., M.Pd',
        'Ritchie Lucky Prabowo, S.Psi., M.M.'
      ]);
    });

    it('should parse authors separated by dash or en-dash', () => {
      const input = 'Prof. Budi Santoso – Dr. Siti Aminah – Eko Prasetyo';
      const result = parseAuthors(input);
      assert.deepEqual(result, [
        'Prof. Budi Santoso',
        'Dr. Siti Aminah',
        'Eko Prasetyo'
      ]);
    });

    it('should strip existing "dkk" suffix from input string', () => {
      const input = 'Author 1, Author 2, Author 3, dkk';
      const result = parseAuthors(input);
      assert.deepEqual(result, ['Author 1', 'Author 2', 'Author 3']);
    });

    it('should handle empty, whitespace, null, or undefined', () => {
      assert.deepEqual(parseAuthors(''), []);
      assert.deepEqual(parseAuthors('   '), []);
      assert.deepEqual(parseAuthors(null), []);
      assert.deepEqual(parseAuthors(undefined), []);
    });
  });

  describe('formatAuthors() [for Catalog, Landing Page, & Dashboard]', () => {
    it('should return all authors when count <= 4', () => {
      const input = 'Author 1, Author 2, Author 3, Author 4';
      assert.equal(formatAuthors(input), 'Author 1, Author 2, Author 3, Author 4');
    });

    it('should truncate and append "dkk" when count > 4', () => {
      const input = 'Author 1, Author 2, Author 3, Author 4, Author 5, Author 6';
      const result = formatAuthors(input);
      assert.equal(result, 'Author 1, Author 2, Author 3, Author 4, dkk');
      assert.match(result, /\bdkk\b/);
    });
  });

  describe('formatAllAuthors() [for Book Details Page]', () => {
    it('should return single author correctly', () => {
      assert.equal(formatAllAuthors('Jane Doe'), 'Jane Doe');
    });

    it('should return multiple authors (2 authors) without "dkk"', () => {
      const input = 'Abogo Boga, Kukik Kukuk';
      const result = formatAllAuthors(input);
      assert.equal(result, 'Abogo Boga, Kukik Kukuk');
      assert.doesNotMatch(result, /\bdkk\b/);
    });

    it('should return 4 authors without "dkk"', () => {
      const input = 'Penulis Satu, Penulis Dua, Penulis Tiga, Penulis Empat';
      const result = formatAllAuthors(input);
      assert.equal(result, 'Penulis Satu, Penulis Dua, Penulis Tiga, Penulis Empat');
      assert.doesNotMatch(result, /\bdkk\b/);
    });

    it('should return ALL authors when count is 5 (no truncation, NO "dkk")', () => {
      const input = 'Penulis 1, Penulis 2, Penulis 3, Penulis 4, Penulis 5';
      const result = formatAllAuthors(input);
      assert.equal(result, 'Penulis 1, Penulis 2, Penulis 3, Penulis 4, Penulis 5');
      assert.doesNotMatch(result, /\bdkk\b/);
    });

    it('should return ALL authors when count is 10 (no truncation, NO "dkk")', () => {
      const authorsList = Array.from({ length: 10 }, (_, i) => `Penulis ${i + 1}`);
      const input = authorsList.join(', ');
      const result = formatAllAuthors(input);
      assert.equal(result, input);
      assert.doesNotMatch(result, /\bdkk\b/);
      assert.equal(result.split(', ').length, 10);
    });

    it('should preserve academic degrees while listing all authors without "dkk"', () => {
      const input = 'Dr. Yusuf, S.E., M.M., Asrofi, S.Pd., M.Pd, Ritchie Lucky Prabowo, S.Psi., M.M., Siti Nurhaliza, M.Sc, Budi Raharjo, Ph.D';
      const result = formatAllAuthors(input);
      assert.equal(
        result,
        'Dr. Yusuf, S.E., M.M., Asrofi, S.Pd., M.Pd, Ritchie Lucky Prabowo, S.Psi., M.M., Siti Nurhaliza, M.Sc, Budi Raharjo, Ph.D'
      );
      assert.doesNotMatch(result, /\bdkk\b/);
    });

    it('should strip any legacy "dkk" suffix and list all parsed authors cleanly', () => {
      const input = 'Author A, Author B, Author C, Author D, Author E, dkk';
      const result = formatAllAuthors(input);
      assert.equal(result, 'Author A, Author B, Author C, Author D, Author E');
      assert.doesNotMatch(result, /\bdkk\b/);
    });

    it('should return "-" for empty or undefined input', () => {
      assert.equal(formatAllAuthors(null), '-');
      assert.equal(formatAllAuthors(undefined), '-');
      assert.equal(formatAllAuthors(''), '-');
      assert.equal(formatAllAuthors('   '), '-');
    });
  });

  describe('Contract Verification on details-book.astro', () => {
    const detailsBookPath = resolve(process.cwd(), 'src/pages/details-book.astro');
    const content = readFileSync(detailsBookPath, 'utf-8');

    it('details-book.astro must import formatAllAuthors', () => {
      assert.match(content, /import\s*\{[^}]*formatAllAuthors[^}]*\}\s*from\s*['"]\.\.\/lib\/api['"]/);
    });

    it('details-book.astro must use formatAllAuthors for #bookAuthor element', () => {
      assert.match(content, /document\.getElementById\(['"]bookAuthor['"]\)!?\.textContent\s*=\s*formatAllAuthors\(book\.author\)/);
    });

    it('details-book.astro must NOT use formatAuthors for #bookAuthor element', () => {
      assert.doesNotMatch(content, /document\.getElementById\(['"]bookAuthor['"]\)!?\.textContent\s*=\s*formatAuthors\(book\.author\)/);
    });

    it('details-book.astro must use formatAllAuthors for cover alt text', () => {
      assert.match(content, /cover\.alt\s*=\s*`[^`]*formatAllAuthors\(book\.author\)[^`]*`/);
    });
  });

});

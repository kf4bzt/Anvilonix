import assert from 'assert';
import { test } from 'node:test';
import {
  getAllVisible,
  search,
  filterByCategory,
  groupByCategory,
  sortByPosition,
  validateBookmark
} from '../lib/bookmarks.js';

test('testGetAllVisibleShared', () => {
  const bookmarks = [
    { id: 1, title: 'Shared 1', visibility: 'shared', owner: 'alice' },
    { id: 2, title: 'Private Bob', visibility: 'private', owner: 'bob' },
    { id: 3, title: 'Shared 2', visibility: 'shared', owner: 'charlie' }
  ];

  const result = getAllVisible(bookmarks, 'bob');

  // Should include shared bookmarks
  assert.strictEqual(result.length, 3);
  assert(result.some(b => b.id === 1), 'Should include shared bookmark 1');
  assert(result.some(b => b.id === 3), 'Should include shared bookmark 3');
  assert(result.some(b => b.id === 2), 'Should include private bookmark owned by bob');
});

test('testGetAllVisiblePrivate', () => {
  const bookmarks = [
    { id: 1, title: 'Shared 1', visibility: 'shared', owner: 'alice' },
    { id: 2, title: 'Private Alice', visibility: 'private', owner: 'alice' },
    { id: 3, title: 'Private Bob', visibility: 'private', owner: 'bob' }
  ];

  const result = getAllVisible(bookmarks, 'alice');

  // Should include shared and alice's private
  assert.strictEqual(result.length, 2);
  assert(result.some(b => b.id === 1), 'Should include shared bookmark');
  assert(result.some(b => b.id === 2), 'Should include own private bookmark');
  assert(!result.some(b => b.id === 3), 'Should not include bob\'s private bookmark');
});

test('testSearch', () => {
  const bookmarks = [
    { id: 1, title: 'GitHub', description: 'Code hosting', category: 'dev' },
    { id: 2, title: 'Stack Overflow', description: 'Q&A for developers', category: 'dev' },
    { id: 3, title: 'Reddit', description: 'Social forum', category: 'social' },
    { id: 4, title: 'Python Docs', description: 'Official Python documentation', category: 'docs' }
  ];

  const result = search(bookmarks, 'python');

  // Should find Python in title and description (case-insensitive)
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].id, 4);
});

test('testFilterByCategory', () => {
  const bookmarks = [
    { id: 1, title: 'GitHub', category: 'dev' },
    { id: 2, title: 'Stack Overflow', category: 'dev' },
    { id: 3, title: 'Reddit', category: 'social' },
    { id: 4, title: 'Python Docs', category: 'docs' }
  ];

  const result = filterByCategory(bookmarks, 'dev');

  // Should return only dev category
  assert.strictEqual(result.length, 2);
  assert(result.every(b => b.category === 'dev'), 'All should be dev category');
  assert(result.some(b => b.id === 1), 'Should include GitHub');
  assert(result.some(b => b.id === 2), 'Should include Stack Overflow');
});

test('testGroupByCategory', () => {
  const bookmarks = [
    { id: 1, title: 'GitHub', category: 'dev' },
    { id: 2, title: 'Stack Overflow', category: 'dev' },
    { id: 3, title: 'Reddit', category: 'social' }
  ];

  const result = groupByCategory(bookmarks);

  // Should be an object with categories as keys
  assert.strictEqual(typeof result, 'object');
  assert(result.hasOwnProperty('dev'), 'Should have dev category');
  assert(result.hasOwnProperty('social'), 'Should have social category');
  assert.strictEqual(result.dev.length, 2);
  assert.strictEqual(result.social.length, 1);
});

test('testValidateBookmarkValid', () => {
  const bookmark = {
    title: 'Valid Bookmark',
    url: 'https://example.com',
    category: 'dev',
    visibility: 'shared'
  };

  const result = validateBookmark(bookmark);

  // Should pass validation
  assert.strictEqual(result.valid, true);
  assert.strictEqual(Array.isArray(result.errors), true);
  assert.strictEqual(result.errors.length, 0);
});

test('testValidateBookmarkInvalid', () => {
  const bookmark = {
    title: '',
    url: 'not-a-valid-url',
    category: '',
    visibility: 'invalid'
  };

  const result = validateBookmark(bookmark);

  // Should fail validation with errors
  assert.strictEqual(result.valid, false);
  assert.strictEqual(Array.isArray(result.errors), true);
  assert(result.errors.length > 0, 'Should have errors');
});

export function getAllVisible(bookmarks, username) {
  return bookmarks.filter(b => b.visibility === 'shared' || b.owner === username);
}

export function search(bookmarks, query) {
  const lowerQuery = query.toLowerCase();
  return bookmarks.filter(b => {
    const title = (b.title || '').toLowerCase();
    const description = (b.description || '').toLowerCase();
    return title.includes(lowerQuery) || description.includes(lowerQuery);
  });
}

export function filterByCategory(bookmarks, category) {
  return bookmarks.filter(b => b.category === category);
}

export function groupByCategory(bookmarks) {
  const grouped = {};
  bookmarks.forEach(b => {
    if (!grouped[b.category]) {
      grouped[b.category] = [];
    }
    grouped[b.category].push(b);
  });
  return grouped;
}

export function sortByPosition(bookmarks, favorites = []) {
  const favSet = new Set(favorites);

  // Partition bookmarks into favorites and non-favorites
  const favBookmarks = bookmarks.filter(b => favSet.has(b.id));
  const regularBookmarks = bookmarks.filter(b => !favSet.has(b.id));

  // Sort both by position
  const sortByPos = (a, b) => (a.position || 0) - (b.position || 0);
  favBookmarks.sort(sortByPos);
  regularBookmarks.sort(sortByPos);

  // Combine: favorites first, then regular
  return [...favBookmarks, ...regularBookmarks];
}

export function validateBookmark(bookmark) {
  const errors = [];

  // Validate title
  if (!bookmark.title || typeof bookmark.title !== 'string' || bookmark.title.trim() === '') {
    errors.push('Title is required and must be a non-empty string');
  }

  // Validate URL
  if (!bookmark.url || typeof bookmark.url !== 'string') {
    errors.push('URL is required');
  } else {
    try {
      new URL(bookmark.url);
    } catch {
      errors.push('URL must be a valid URL format');
    }
  }

  // Validate category
  if (!bookmark.category || typeof bookmark.category !== 'string' || bookmark.category.trim() === '') {
    errors.push('Category is required and must be a non-empty string');
  }

  // Validate visibility
  if (!bookmark.visibility || typeof bookmark.visibility !== 'string') {
    errors.push('Visibility is required');
  } else if (!['shared', 'private'].includes(bookmark.visibility)) {
    errors.push('Visibility must be either "shared" or "private"');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

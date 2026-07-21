/**
 * Homepage Bookmarks - Frontend Application
 * Vanilla JS SPA with real-time search, filtering, favorites, and drag-drop
 */

// ==================== STATE ====================
const state = {
  user: null,
  bookmarks: [],
  favorites: [],
  categories: [],
  currentCategory: 'all',
  currentSearch: '',
  editingBookmarkId: null,
  renamingCategory: null,
  draggedBookmark: null,
};

// ==================== DOM ELEMENTS ====================
const $root = document.getElementById('root');
const templates = {
  login: document.getElementById('login-screen'),
  dashboard: document.getElementById('dashboard-screen'),
  bookmarkCard: document.getElementById('bookmark-card'),
  categoryItem: document.getElementById('category-item'),
  bookmarkModal: document.getElementById('bookmark-modal-template'),
  categoryModal: document.getElementById('category-modal-template'),
};

// ==================== UTILITY FUNCTIONS ====================

/**
 * Escape HTML special characters to prevent XSS
 */
function escape(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Show/hide loading state
 */
function showLoading(show = true) {
  const grid = document.getElementById('bookmarks-grid');
  if (!grid) return;

  if (show) {
    grid.innerHTML = '<div class="empty-state">Loading...</div>';
  }
}

/**
 * Show error message
 */
function showError(message, containerId = 'login-error') {
  const container = document.getElementById(containerId);
  if (container) {
    container.textContent = message;
    container.classList.add('show');
  }
}

/**
 * Clear error message
 */
function clearError(containerId = 'login-error') {
  const container = document.getElementById(containerId);
  if (container) {
    container.textContent = '';
    container.classList.remove('show');
  }
}

// ==================== API CALLS ====================

/**
 * Check if user is authenticated
 */
async function checkAuth() {
  try {
    const response = await fetch('/api/auth/check');
    if (response.ok) {
      const data = await response.json();
      return data.username;
    }
    return null;
  } catch (err) {
    console.error('Auth check error:', err);
    return null;
  }
}

/**
 * Login user
 */
async function login(username, password) {
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });

    if (response.ok) {
      const data = await response.json();
      return data.username;
    } else {
      const error = await response.json();
      throw new Error(error.error || 'Login failed');
    }
  } catch (err) {
    console.error('Login error:', err);
    throw err;
  }
}

/**
 * Logout user
 */
async function logout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
    return true;
  } catch (err) {
    console.error('Logout error:', err);
    return false;
  }
}

/**
 * Load bookmarks with optional filters
 */
async function loadBookmarks(category = null, search = '') {
  try {
    let url = '/api/bookmarks';
    const params = new URLSearchParams();

    if (category && category !== 'all') {
      params.append('category', category);
    }
    if (search) {
      params.append('search', search);
    }

    if (params.toString()) {
      url += '?' + params.toString();
    }

    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      state.bookmarks = data.bookmarks || [];
      // Load favorites info if available
      await loadFavorites();
      return state.bookmarks;
    }
    return [];
  } catch (err) {
    console.error('Load bookmarks error:', err);
    return [];
  }
}

/**
 * Get current user's favorites
 */
async function loadFavorites() {
  try {
    const response = await fetch('/api/bookmarks/favorites');
    if (response.ok) {
      const data = await response.json();
      state.favorites = data.favorites || [];
    } else {
      state.favorites = [];
    }
  } catch (err) {
    console.error('Load favorites error:', err);
    state.favorites = [];
  }
}

/**
 * Get all unique categories from bookmarks
 */
function getCategories(bookmarks) {
  const categoryMap = {};

  bookmarks.forEach(bookmark => {
    if (bookmark.category) {
      categoryMap[bookmark.category] = (categoryMap[bookmark.category] || 0) + 1;
    }
  });

  return Object.keys(categoryMap)
    .sort()
    .map(name => ({
      name,
      count: categoryMap[name],
    }));
}

/**
 * Create a new bookmark
 */
async function createBookmark(bookmarkData) {
  try {
    const response = await fetch('/api/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bookmarkData),
    });

    if (response.ok) {
      const newBookmark = await response.json();
      return newBookmark;
    } else {
      const error = await response.json();
      throw new Error(error.error || 'Failed to create bookmark');
    }
  } catch (err) {
    console.error('Create bookmark error:', err);
    throw err;
  }
}

/**
 * Update a bookmark
 */
async function updateBookmark(id, updates) {
  try {
    const response = await fetch(`/api/bookmarks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });

    if (response.ok) {
      const updated = await response.json();
      return updated;
    } else {
      const error = await response.json();
      throw new Error(error.error || 'Failed to update bookmark');
    }
  } catch (err) {
    console.error('Update bookmark error:', err);
    throw err;
  }
}

/**
 * Delete a bookmark
 */
async function deleteBookmark(id) {
  try {
    const response = await fetch(`/api/bookmarks/${id}`, {
      method: 'DELETE',
    });

    if (response.ok || response.status === 204) {
      return true;
    } else {
      const error = await response.json();
      throw new Error(error.error || 'Failed to delete bookmark');
    }
  } catch (err) {
    console.error('Delete bookmark error:', err);
    throw err;
  }
}

/**
 * Toggle favorite status
 */
async function toggleFavorite(id, isFavorite) {
  try {
    const response = await fetch(`/api/bookmarks/${id}/favorite`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorite: isFavorite }),
    });

    if (response.ok) {
      return true;
    }
    return false;
  } catch (err) {
    console.error('Toggle favorite error:', err);
    return false;
  }
}

// ==================== SCREEN RENDERING ====================

/**
 * Render login screen
 */
function renderLogin() {
  const template = templates.login.content.cloneNode(true);
  $root.innerHTML = '';
  $root.appendChild(template);

  const loginScreen = document.querySelector('.login-screen');
  loginScreen.classList.add('active');

  const form = document.getElementById('login-form');
  form.addEventListener('submit', handleLogin);
}

/**
 * Render dashboard screen
 */
function renderDashboard() {
  const template = templates.dashboard.content.cloneNode(true);
  $root.innerHTML = '';
  $root.appendChild(template);

  // Remove any existing modals to avoid duplicates
  const existingModals = document.querySelectorAll('.modal');
  existingModals.forEach(modal => modal.remove());

  // Add modals to DOM
  const bookmarkModalTemplate = templates.bookmarkModal.content.cloneNode(true);
  document.body.appendChild(bookmarkModalTemplate);
  const addedBookmarkModal = document.getElementById('bookmark-modal');

  const categoryModalTemplate = templates.categoryModal.content.cloneNode(true);
  document.body.appendChild(categoryModalTemplate);
  const addedCategoryModal = document.getElementById('category-modal');

  const dashboardScreen = document.querySelector('.dashboard-screen');
  dashboardScreen.classList.add('active');

  // Update username display
  if (state.user) {
    const usernameDisplay = document.getElementById('username-display');
    if (usernameDisplay) {
      usernameDisplay.textContent = state.user;
    }
  }

  // Wire up all event listeners
  attachEventListeners();

  // Load initial data
  loadAndRender();
}

/**
 * Render bookmark cards in grid
 */
async function renderBookmarks(bookmarks) {
  const grid = document.getElementById('bookmarks-grid');
  const emptyState = document.getElementById('empty-state');

  if (!bookmarks || bookmarks.length === 0) {
    grid.innerHTML = '';
    emptyState.style.display = 'flex';
    document.getElementById('bookmark-count').textContent = '0 bookmarks';
    return;
  }

  emptyState.style.display = 'none';
  grid.innerHTML = '';

  // Update bookmark count
  document.getElementById('bookmark-count').textContent = `${bookmarks.length} bookmark${bookmarks.length !== 1 ? 's' : ''}`;

  for (const bookmark of bookmarks) {
    const card = templates.bookmarkCard.content.cloneNode(true);

    // Set icon
    const iconImg = card.querySelector('.icon-img');
    const iconUrl = `/api/icons/generate?text=${encodeURIComponent(bookmark.title)}&seed=${bookmark.id}`;
    iconImg.src = iconUrl;
    iconImg.alt = `${bookmark.title} icon`;

    // Set card content
    card.querySelector('.bookmark-title').textContent = bookmark.title;
    card.querySelector('.bookmark-description').textContent = bookmark.description || '';
    card.querySelector('.bookmark-category').textContent = bookmark.category;
    card.querySelector('.bookmark-link').href = bookmark.url;

    // Set actions
    const favoriteBtn = card.querySelector('.btn-favorite');
    const editBtn = card.querySelector('.btn-edit');
    const deleteBtn = card.querySelector('.btn-delete');
    const cardElement = card.querySelector('.bookmark-card');

    // Check if user is owner
    const isOwner = state.user === bookmark.owner;
    if (!isOwner) {
      editBtn.style.display = 'none';
      deleteBtn.style.display = 'none';
    }

    // Favorite button
    favoriteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      handleFavoriteClick(bookmark.id, favoriteBtn);
    });

    // Edit button
    if (isOwner) {
      editBtn.addEventListener('click', (e) => {
        e.preventDefault();
        handleEditClick(bookmark);
      });
    }

    // Delete button
    if (isOwner) {
      deleteBtn.addEventListener('click', (e) => {
        e.preventDefault();
        handleDeleteClick(bookmark.id, cardElement);
      });
    }

    // Drag and drop
    cardElement.addEventListener('dragstart', (e) => {
      state.draggedBookmark = bookmark.id;
      cardElement.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });

    cardElement.addEventListener('dragend', () => {
      cardElement.classList.remove('dragging', 'drag-over');
      state.draggedBookmark = null;
    });

    cardElement.addEventListener('dragover', (e) => {
      e.preventDefault();
      cardElement.classList.add('drag-over');
      e.dataTransfer.dropEffect = 'move';
    });

    cardElement.addEventListener('dragleave', () => {
      cardElement.classList.remove('drag-over');
    });

    cardElement.addEventListener('drop', async (e) => {
      e.preventDefault();
      cardElement.classList.remove('drag-over');

      if (state.draggedBookmark && state.draggedBookmark !== bookmark.id) {
        // Reorder bookmarks locally and update positions
        const draggedIndex = state.bookmarks.findIndex(b => b.id === state.draggedBookmark);
        const targetIndex = state.bookmarks.findIndex(b => b.id === bookmark.id);

        if (draggedIndex !== -1 && targetIndex !== -1) {
          const [movedBookmark] = state.bookmarks.splice(draggedIndex, 1);
          state.bookmarks.splice(targetIndex, 0, movedBookmark);

          // Update position on server
          await updateBookmark(movedBookmark.id, { position: targetIndex });
          await renderBookmarks(state.bookmarks);
        }
      }
    });

    grid.appendChild(card);
  }
}

/**
 * Render categories sidebar
 */
async function renderCategories() {
  const categoriesList = document.querySelector('.categories-list');
  if (!categoriesList) return;

  categoriesList.innerHTML = '';

  // Add "All Bookmarks" button
  const allBtn = document.createElement('button');
  allBtn.className = 'category-item active';
  allBtn.dataset.category = 'all';
  allBtn.innerHTML = `
    <span class="category-name">All Bookmarks</span>
    <span class="category-count">${state.bookmarks.length}</span>
  `;
  allBtn.addEventListener('click', () => handleCategoryClick('all'));
  categoriesList.appendChild(allBtn);

  // Add "Favorites" button
  const favoritesCount = state.bookmarks.filter(b => state.favorites.includes(b.id)).length;
  const favBtn = document.createElement('button');
  favBtn.className = 'category-item';
  if (state.currentCategory === 'favorites') {
    favBtn.classList.add('active');
  }
  favBtn.dataset.category = 'favorites';
  favBtn.innerHTML = `
    <span class="category-name">⭐ Favorites</span>
    <span class="category-count">${favoritesCount}</span>
  `;
  favBtn.addEventListener('click', () => handleCategoryClick('favorites'));
  categoriesList.appendChild(favBtn);

  // Fetch all categories from API (including empty ones)
  try {
    const response = await fetch('/api/bookmarks/categories');
    if (!response.ok) throw new Error('Failed to load categories');
    const { categories: allCategoryNames } = await response.json();

    // Create a map of category names to counts from bookmarks
    const categoryMap = {};
    state.bookmarks.forEach(b => {
      categoryMap[b.category] = (categoryMap[b.category] || 0) + 1;
    });

    // Render each category
    allCategoryNames.forEach(name => {
      const count = categoryMap[name] || 0;

      const wrapper = document.createElement('div');
      wrapper.className = 'category-item-wrapper';

      const catBtn = document.createElement('button');
      catBtn.className = 'category-item';
      if (state.currentCategory === name) {
        catBtn.classList.add('active');
      }
      catBtn.dataset.category = name;
      catBtn.innerHTML = `
        <span class="category-name">${escape(name)}</span>
        <span class="category-count">${count}</span>
      `;
      catBtn.addEventListener('click', () => handleCategoryClick(name));

      const addBtn = document.createElement('button');
      addBtn.className = 'category-add-btn';
      addBtn.setAttribute('aria-label', 'Add bookmark to category');
      addBtn.setAttribute('title', 'Add bookmark to category');
      addBtn.innerHTML = '+';
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleAddBookmark(name);
      });

      const renameBtn = document.createElement('button');
      renameBtn.className = 'category-rename-btn';
      renameBtn.setAttribute('aria-label', 'Rename category');
      renameBtn.setAttribute('title', 'Rename category');
      renameBtn.innerHTML = '✎';
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleRenameCategory(name);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'category-delete-btn';
      deleteBtn.setAttribute('aria-label', 'Delete category');
      deleteBtn.setAttribute('title', 'Delete category');
      deleteBtn.innerHTML = '✕';
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteCategory(name, count);
      });

      wrapper.appendChild(catBtn);
      wrapper.appendChild(addBtn);
      wrapper.appendChild(renameBtn);
      wrapper.appendChild(deleteBtn);
      categoriesList.appendChild(wrapper);
    });
  } catch (err) {
    console.error('Error loading categories:', err);
  }
}

// ==================== EVENT HANDLERS ====================

/**
 * Handle login form submission
 */
async function handleLogin(e) {
  e.preventDefault();
  clearError();

  const usernameInput = document.getElementById('username-input');
  const passwordInput = document.getElementById('password-input');
  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (!username || !password) {
    showError('Please enter username and password');
    return;
  }

  try {
    const loggedInUser = await login(username, password);
    state.user = loggedInUser;
    renderDashboard();
  } catch (err) {
    showError(err.message);
    passwordInput.value = '';
  }
}

/**
 * Handle logout
 */
async function handleLogout() {
  await logout();
  state.user = null;
  state.bookmarks = [];
  state.favorites = [];
  state.currentCategory = 'all';
  state.currentSearch = '';
  renderLogin();
}

/**
 * Handle search input
 */
function handleSearch(e) {
  state.currentSearch = e.target.value.trim();
  applyFilters();
}

/**
 * Handle category click
 */
function handleCategoryClick(category) {
  state.currentCategory = category;
  state.currentSearch = '';

  // Clear search input
  const searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.value = '';
  }

  // Update active category button
  document.querySelectorAll('.category-item').forEach(btn => {
    btn.classList.remove('active');
    if (btn.dataset.category === category) {
      btn.classList.add('active');
    }
  });

  applyFilters();
}

/**
 * Handle delete category
 */
async function handleDeleteCategory(categoryName, count) {
  let deleteBookmarks = false;

  if (count > 0) {
    // Confirm deletion if category has bookmarks
    const confirmed = confirm(
      `Delete category "${categoryName}"?\n\nThis category has ${count} bookmark(s).\n\nDelete bookmarks too?`
    );
    if (!confirmed) return;
    deleteBookmarks = true;
  } else {
    // Empty category - just confirm deletion
    const confirmed = confirm(`Delete empty category "${categoryName}"?`);
    if (!confirmed) return;
  }

  try {
    const url = `/api/bookmarks/categories/${encodeURIComponent(categoryName)}?deleteBookmarks=${deleteBookmarks}`;
    const response = await fetch(url, { method: 'DELETE' });

    if (response.ok || response.status === 204) {
      // Reload bookmarks to sync state
      await loadAndRender();
      showSuccess(`Category "${categoryName}" deleted!`);

      // Reset to All if current category was deleted
      if (state.currentCategory === categoryName) {
        handleCategoryClick('all');
      }
    } else {
      const error = await response.json();
      showError(error.error || 'Failed to delete category');
    }
  } catch (err) {
    showError('Error deleting category: ' + err.message);
  }
}

/**
 * Handle favorite button click
 */
async function handleFavoriteClick(bookmarkId, button) {
  const isFavorited = button.classList.contains('favorited');
  const success = await toggleFavorite(bookmarkId, !isFavorited);

  if (success) {
    button.classList.toggle('favorited');

    if (!isFavorited) {
      button.textContent = '★';
      // Add to favorites
      if (!state.favorites.includes(bookmarkId)) {
        state.favorites.push(bookmarkId);
      }
    } else {
      button.textContent = '★';
      // Remove from favorites
      state.favorites = state.favorites.filter(id => id !== bookmarkId);
    }

    // Update favorites count in sidebar
    await renderCategories();
  }
}

/**
 * Handle edit button click
 */
function handleEditClick(bookmark) {
  state.editingBookmarkId = bookmark.id;

  const modalTitle = document.getElementById('modal-title');
  modalTitle.textContent = 'Edit Bookmark';

  // Populate form
  document.getElementById('bookmark-title').value = bookmark.title;
  document.getElementById('bookmark-url').value = bookmark.url;
  document.getElementById('bookmark-category').value = bookmark.category;
  document.getElementById('bookmark-description').value = bookmark.description || '';
  document.getElementById('bookmark-visibility').value = bookmark.visibility;

  showModal();
}

/**
 * Handle delete button click
 */
async function handleDeleteClick(bookmarkId, cardElement) {
  if (!confirm('Are you sure you want to delete this bookmark?')) {
    return;
  }

  try {
    const success = await deleteBookmark(bookmarkId);
    if (success) {
      cardElement.remove();
      state.bookmarks = state.bookmarks.filter(b => b.id !== bookmarkId);
      renderCategories();
      document.getElementById('bookmark-count').textContent =
        `${state.bookmarks.length} bookmark${state.bookmarks.length !== 1 ? 's' : ''}`;
    }
  } catch (err) {
    alert('Failed to delete bookmark: ' + err.message);
  }
}

/**
 * Handle add bookmark button
 */
function handleAddBookmark(preselectedCategory = null) {
  state.editingBookmarkId = null;

  const modalTitle = document.getElementById('modal-title');
  if (modalTitle) {
    modalTitle.textContent = 'Add Bookmark';
  }

  // Clear form
  const bookmarkForm = document.getElementById('bookmark-form');
  if (bookmarkForm) {
    bookmarkForm.reset();
  }

  // Pre-fill category if provided
  const categoryInput = document.getElementById('bookmark-category');
  if (categoryInput && preselectedCategory) {
    categoryInput.value = preselectedCategory;
  }

  const visibilitySelect = document.getElementById('bookmark-visibility');
  if (visibilitySelect) {
    visibilitySelect.value = 'private';
  }

  clearError('form-error');

  // Hide category modal if open and show bookmark modal
  hideModal();
  const bookmarkModal = document.getElementById('bookmark-modal');
  if (bookmarkModal) {
    bookmarkModal.classList.add('active');
  }
}

/**
 * Handle add category button click
 */
function handleAddCategory() {
  // Create mode (not renaming)
  state.renamingCategory = null;

  // Clear form
  const categoryForm = document.getElementById('category-form');
  if (categoryForm) {
    categoryForm.reset();
  }

  // Reset modal to create-mode labels
  const modalTitle = document.getElementById('category-modal-title');
  if (modalTitle) modalTitle.textContent = 'Add Category';
  const submitBtn = document.querySelector('#category-form button[type="submit"]');
  if (submitBtn) submitBtn.textContent = 'Create Category';

  clearError('category-error');

  // Hide bookmark modal if open and show category modal
  hideModal();
  const categoryModal = document.getElementById('category-modal');
  if (categoryModal) {
    categoryModal.classList.add('active');
  }
}

/**
 * Handle rename category button click — opens the category modal in rename mode.
 */
function handleRenameCategory(oldName) {
  state.renamingCategory = oldName;

  // Pre-fill the input with the current name
  const nameInput = document.getElementById('category-name');
  if (nameInput) nameInput.value = oldName;

  // Switch modal to rename-mode labels
  const modalTitle = document.getElementById('category-modal-title');
  if (modalTitle) modalTitle.textContent = 'Rename Category';
  const submitBtn = document.querySelector('#category-form button[type="submit"]');
  if (submitBtn) submitBtn.textContent = 'Rename';

  clearError('category-error');

  // Hide bookmark modal if open and show category modal
  hideModal();
  const categoryModal = document.getElementById('category-modal');
  if (categoryModal) {
    categoryModal.classList.add('active');
  }
}

/**
 * Handle category form submission — creates a new category or renames an
 * existing one depending on state.renamingCategory.
 */
async function handleCategorySubmit(e) {
  e.preventDefault();
  clearError('category-error');

  const categoryName = document.getElementById('category-name').value.trim();

  if (!categoryName) {
    showError('Please enter a category name', 'category-error');
    return;
  }

  const oldName = state.renamingCategory;

  try {
    let response;
    if (oldName) {
      // Rename mode — no-op if unchanged
      if (categoryName === oldName) {
        hideModal();
        state.renamingCategory = null;
        return;
      }
      response = await fetch(`/api/bookmarks/categories/${encodeURIComponent(oldName)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newName: categoryName }),
      });
    } else {
      // Create mode
      response = await fetch('/api/bookmarks/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: categoryName }),
      });
    }

    if (response.ok) {
      hideModal();

      if (oldName) {
        // Keep the current view selected if it was the renamed category
        if (state.currentCategory === oldName) {
          state.currentCategory = categoryName;
        }
        state.renamingCategory = null;
        // Bookmarks carry the category, so refresh them too
        await loadBookmarks();
        applyFilters();
      }

      await renderCategories();
      showSuccess(oldName ? 'Category renamed!' : 'Category created!');
    } else {
      const error = await response.json();
      showError(
        error.error || (oldName ? 'Failed to rename category' : 'Failed to create category'),
        'category-error'
      );
    }
  } catch (err) {
    showError((oldName ? 'Error renaming category: ' : 'Error creating category: ') + err.message, 'category-error');
  }
}

/**
 * Show temporary success message
 */
function showSuccess(message) {
  const div = document.createElement('div');
  div.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    background: #00ff00;
    color: #000;
    padding: 12px 20px;
    border-radius: 4px;
    z-index: 2000;
    font-weight: bold;
  `;
  div.textContent = message;
  document.body.appendChild(div);
  setTimeout(() => div.remove(), 2000);
}

/**
 * Handle bookmark form submission
 */
async function handleBookmarkSubmit(e) {
  e.preventDefault();
  clearError('form-error');

  const title = document.getElementById('bookmark-title').value.trim();
  const url = document.getElementById('bookmark-url').value.trim();
  const category = document.getElementById('bookmark-category').value.trim();
  const description = document.getElementById('bookmark-description').value.trim();
  const visibility = document.getElementById('bookmark-visibility').value;

  if (!title || !url || !category) {
    showError('Please fill in all required fields', 'form-error');
    return;
  }

  try {
    const bookmarkData = { title, url, category, description, visibility };

    if (state.editingBookmarkId) {
      // Update existing
      const updated = await updateBookmark(state.editingBookmarkId, bookmarkData);

      // Update in state
      const index = state.bookmarks.findIndex(b => b.id === state.editingBookmarkId);
      if (index !== -1) {
        state.bookmarks[index] = { ...state.bookmarks[index], ...updated };
      }
    } else {
      // Create new
      const newBookmark = await createBookmark(bookmarkData);
      state.bookmarks.push(newBookmark);
    }

    hideModal();
    renderCategories();
    await renderBookmarks(getFilteredBookmarks());
  } catch (err) {
    showError(err.message, 'form-error');
  }
}

/**
 * Filter bookmarks based on current search and category
 */
function getFilteredBookmarks() {
  let filtered = [...state.bookmarks];

  // Apply category filter
  if (state.currentCategory === 'favorites') {
    // Show only favorited bookmarks
    filtered = filtered.filter(b => state.favorites.includes(b.id));
  } else if (state.currentCategory !== 'all') {
    // Show bookmarks in specific category
    filtered = filtered.filter(b => b.category === state.currentCategory);
  }

  // Apply search filter
  if (state.currentSearch) {
    const query = state.currentSearch.toLowerCase();
    filtered = filtered.filter(b => {
      const title = (b.title || '').toLowerCase();
      const description = (b.description || '').toLowerCase();
      return title.includes(query) || description.includes(query);
    });
  }

  return filtered;
}

/**
 * Apply filters and re-render
 */
async function applyFilters() {
  const filtered = getFilteredBookmarks();

  // Update content title
  const contentTitle = document.getElementById('content-title');
  if (state.currentCategory === 'all') {
    contentTitle.textContent = 'All Bookmarks';
  } else if (state.currentCategory === 'favorites') {
    contentTitle.textContent = '⭐ Favorites';
  } else {
    contentTitle.textContent = escape(state.currentCategory);
  }

  await renderBookmarks(filtered);
}

/**
 * Show modal
 */
function showModal() {
  const modal = document.getElementById('bookmark-modal');
  if (modal) {
    modal.classList.add('active');
  }
}

/**
 * Hide modal
 */
function hideModal() {
  const bookmarkModal = document.getElementById('bookmark-modal');
  if (bookmarkModal) {
    bookmarkModal.classList.remove('active');
  }

  const categoryModal = document.getElementById('category-modal');
  if (categoryModal) {
    categoryModal.classList.remove('active');
  }
}

// ==================== EVENT LISTENER SETUP ====================

/**
 * Attach all event listeners to dashboard
 */
function attachEventListeners() {
  // Logout
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }

  // Search
  const searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.addEventListener('input', handleSearch);
  }

  // Add bookmark button
  const addBookmarkBtn = document.getElementById('add-bookmark-btn');
  if (addBookmarkBtn) {
    addBookmarkBtn.addEventListener('click', handleAddBookmark);
  }

  // Mobile menu toggle
  const menuToggle = document.getElementById('menu-toggle');
  const sidebar = document.getElementById('sidebar');
  if (menuToggle && sidebar) {
    menuToggle.addEventListener('click', () => {
      sidebar.classList.toggle('active');
    });
  }

  // Close sidebar (mobile)
  const closeSidebar = document.querySelector('.close-sidebar');
  if (closeSidebar && sidebar) {
    closeSidebar.addEventListener('click', () => {
      sidebar.classList.remove('active');
    });
  }

  // Bookmark form
  const bookmarkForm = document.getElementById('bookmark-form');
  if (bookmarkForm) {
    bookmarkForm.addEventListener('submit', handleBookmarkSubmit);
  }

  // Category form
  const categoryForm = document.getElementById('category-form');
  if (categoryForm) {
    categoryForm.addEventListener('submit', handleCategorySubmit);
  }

  // Add category button
  const addCategoryBtn = document.getElementById('add-category-btn');
  if (addCategoryBtn) {
    addCategoryBtn.addEventListener('click', handleAddCategory);
  }

  // Modal close buttons
  const modalCloseButtons = document.querySelectorAll('.modal-close');
  modalCloseButtons.forEach(btn => {
    btn.addEventListener('click', hideModal);
  });

  // Modal cancel buttons
  const cancelBtns = document.querySelectorAll('.cancel-btn, .cancel-btn-category');
  cancelBtns.forEach(btn => {
    btn.addEventListener('click', hideModal);
  });

  // Close modal on backdrop click
  const bookmarkModal = document.getElementById('bookmark-modal');
  if (bookmarkModal) {
    bookmarkModal.addEventListener('click', (e) => {
      if (e.target === bookmarkModal) {
        hideModal();
      }
    });
  }

  const categoryModal = document.getElementById('category-modal');
  if (categoryModal) {
    categoryModal.addEventListener('click', (e) => {
      if (e.target === categoryModal) {
        hideModal();
      }
    });
  }

  // Close sidebar on backdrop click (mobile)
  if (sidebar) {
    document.addEventListener('click', (e) => {
      const isClickInsideSidebar = sidebar.contains(e.target);
      const isClickOnToggle = menuToggle && menuToggle.contains(e.target);

      if (!isClickInsideSidebar && !isClickOnToggle && sidebar.classList.contains('active')) {
        sidebar.classList.remove('active');
      }
    });
  }
}

/**
 * Load and render initial data
 */
async function loadAndRender() {
  showLoading();

  try {
    await loadBookmarks();
    await renderCategories();
    await renderBookmarks(getFilteredBookmarks());
  } catch (err) {
    console.error('Error loading data:', err);
    const grid = document.getElementById('bookmarks-grid');
    if (grid) {
      grid.innerHTML = '<div class="empty-state">Error loading bookmarks</div>';
    }
  }
}

// ==================== INITIALIZATION ====================

/**
 * Boot application
 */
async function boot() {
  try {
    const username = await checkAuth();

    if (username) {
      state.user = username;
      renderDashboard();
    } else {
      renderLogin();
    }
  } catch (err) {
    console.error('Boot error:', err);
    renderLogin();
  }
}

// Start application when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

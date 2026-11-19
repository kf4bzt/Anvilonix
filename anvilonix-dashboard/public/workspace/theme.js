// Applies the saved theme before the first paint (a classic script in <head>, so it runs
// before the stylesheet renders). "dark" is the default; "light" and "system" are opt-in.
// Stored in this browser only.
(function () {
  var theme = 'dark';
  try { theme = localStorage.getItem('anvilonix.theme') || 'dark'; } catch (e) { /* storage blocked */ }
  if (theme !== 'light' && theme !== 'system') theme = 'dark';
  document.documentElement.setAttribute('data-theme', theme);
})();

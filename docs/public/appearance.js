// Run before VitePress reads the theme, including on visits with its old system default.
try {
  const key = 'vitepress-theme-appearance';
  const theme = localStorage.getItem(key);
  if (!theme || theme === 'auto') localStorage.setItem(key, 'dark');
} catch {
  document.documentElement.classList.add('dark');
}

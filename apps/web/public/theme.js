// Runs before the page is drawn, so that a dark page never flashes white. It is a file of its
// own because the content policy does not allow scripts written into the page.
try {
  if (localStorage.getItem('seans.theme') === 'sala') {
    document.documentElement.dataset.theme = 'sala';
  }
} catch {
  // Storage can be switched off. The page is light then.
}

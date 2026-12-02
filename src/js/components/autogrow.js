// The chat box starts one line tall and grows with what's typed, up to its
// CSS max-height (about ten lines); past that it scrolls.
export function fitTextarea(textarea) {
  if (!textarea || !textarea.isConnected) return;
  textarea.style.height = 'auto';
  const height = textarea.scrollHeight;
  // Not laid out (a hidden view): leave it for the next fit.
  if (!height) { textarea.style.height = ''; return; }
  const max = parseFloat(getComputedStyle(textarea).maxHeight) || Infinity;
  textarea.style.height = `${Math.min(height, max)}px`;
  textarea.style.overflowY = height > max ? 'auto' : 'hidden';
}

/** Fits the box now and whenever it's typed in. */
export function autoGrow(textarea) {
  textarea.addEventListener('input', () => fitTextarea(textarea));
  fitTextarea(textarea);
}

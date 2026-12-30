// A button that is drawn anew between pressing and letting go (new numbers arrive for its panel just then) is another element
// for the browser, which then reports no click at all. The press is finished here, on the button that stands in its place.
const what = (b) => [b.id, JSON.stringify(b.dataset), b.id || Object.keys(b.dataset).length ? '' : b.textContent.trim()].join('|');
const buttonAt = (el) => el?.closest?.('button, [role="button"], [role="radio"], [role="tab"]') || null;
let down = null;

export function keepPresses() {
  document.addEventListener('pointerdown', (e) => { const b = e.button === 0 && e.isPrimary ? buttonAt(e.target) : null; down = b && { b, is: what(b) }; }, true);
  document.addEventListener('pointercancel', () => { down = null; }, true);
  document.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || d.b.isConnected) return; // the same element: the browser's own click follows
    const b = buttonAt(document.elementFromPoint(e.clientX, e.clientY));
    if (b && what(b) === d.is) b.click();
  }, true);
}

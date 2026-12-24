// The other half of start.js: a page of the version before, still held by the browser, that is given a module of this
// version. That page has no start.js and the modules around this one may be old, so it is loaded once more: a browser
// asks again for the page itself then, and the new page brings all its modules. Once per tab, never in a circle.
if (typeof window !== 'undefined' && !window.indiaHexStart) {
  try {
    if (!sessionStorage.getItem('indiahex.again')) {
      sessionStorage.setItem('indiahex.again', '1');
      location.reload();
    }
  } catch { /* storage off: goes on with what is here */ }
}

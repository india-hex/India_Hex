// Starts the website's modules, all of one version and all asked for at once.
//
// A browser keeps a file for some minutes without asking again (GitHub Pages: ten). Just after a publish it can hold
// some modules of the version before beside the new page, and the two may not fit together. So on the first visit after
// a publish every module is asked for again before any of them runs; one that has not changed is answered in a few
// bytes. A publish gives every file the same new date, the page's too: that date, kept in localStorage, tells whether
// this browser has the modules of this page.
//
// A new module belongs in one of the two lists (tools/test_config.py checks it).
(() => {
  // A link opened in a tab that already shows the website changes only the part of the address after "#", and the browser
  // does not load the page again. The modules read that part once, at the start: so load it again. The website's own
  // changes of the address (history.replaceState) do not come here. newURL: a page still starting may already have
  // written its own view over the link. A step back or forward between the pages of the politics panel (js/poc/politics.js,
  // which marks them) is not a new link either: the panel follows it itself.
  window.addEventListener('hashchange', (e) => {
    if (history.state?.ihx) return;
    history.replaceState(null, '', e.newURL);
    location.reload();
  });

  // needed at every start: without this list each is found only when the one before it has arrived
  const FIRST = ['main.js', 'data/env.js', 'whole.js', 'data/crypt.js', 'data/shards.js', 'data/hexstore.js', 'data/units.js', 'data/combine.js',
    'data/wording.js', 'data/alliances.js', 'data/nation.js', 'data/seatfill.js', 'data/partycolours.js', 'data/hexnames.js', 'store.js', 'lens.js', 'scales.js', 'booths.js', 'prefetch.js', 'map/view.js',
    'map/bulkhex.js', 'map/overlays.js', 'ui/panel.js', 'ui/panels.js', 'ui/controls.js', 'ui/explorer.js', 'ui/search.js',
    'ui/results.js', 'ui/statusbar.js', 'ui/measure.js', 'ui/geo.js', 'ui/boothcard.js', 'ui/names.js', 'poc/index.js',
    'poc/bar.js', 'poc/hexled.js', 'poc/model.js', 'poc/politics.js', 'poc/seathex.js', 'poc/stories.js', 'poc/topics.js',
    'poc/varlist.js', 'ui/categories.js', 'elections/footprint.js', 'data/places.js', 'data/relate.js', 'data/wider.js', 'ui/compare.js',
    'ui/relation.js', 'ui/more.js', 'ui/info.js', 'ui/press.js', 'ui/listcounts.js', 'poc/seatbyseat.js', 'map/two.js'];
  // loaded when they are first used
  const LATER = ['areas.js', 'listings.js', 'map/hexlabels.js', 'poc/boothsearch.js', 'poc/register.js', 'pollareas.js', 'ui/exporter.js', 'ui/namesearch.js'];
  const MARK = 'indiahex.code';

  window.indiaHexStart = true; // whole.js: this page asks for all modules of its version
  const run = (names) => names.forEach((m) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.async = false; // in this order
    s.src = `js/${m}`;
    document.head.appendChild(s);
  });
  const start = () => {
    FIRST.forEach((m) => {
      const l = document.createElement('link');
      l.rel = 'modulepreload';
      l.href = `js/${m}`;
      document.head.appendChild(l);
    });
    run(['data/env.js']); // ahead of the map libraries: a passphrase screen shows at once
    const rest = () => run(['main.js', 'elections/footprint.js']); // these need the map libraries, which the page loads before its end
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rest, { once: true });
    else rest();
  };

  const version = document.lastModified;
  let had = null;
  try { had = localStorage.getItem(MARK); } catch { /* storage off: asked again at every visit */ }
  if (had === version) { start(); return; }
  const again = async (m) => {
    const r = await fetch(`js/${m}`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${r.status} ${m}`);
    await r.arrayBuffer();
  };
  Promise.all([...FIRST, ...LATER].map(again))
    .then(() => { try { localStorage.setItem(MARK, version); } catch { /* storage off */ } }, () => {}) // offline: with what is here
    .then(start);
})();

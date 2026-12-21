/* Semantic Markdown runtime — used by the VS Code preview and by exported HTML. */
(function () {
  'use strict';

  // Pure helpers (unit-tested in Node via module.exports)

  /**
   * Map a 0-based source line through edits made since it was measured.
   * Each edit is [startLine, endLine, insertedLineBreaks], in the order they were applied.
   */
  function mapLine(line, edits) {
    for (const [start, end, breaks] of edits || []) {
      if (line > end) line += breaks - (end - start);
      else if (line > start) line = Math.min(line, start + breaks);
    }
    return line;
  }

  /**
   * Bring an anchor ({ line, offset }) measured in document version `from` to version `to`.
   * `sync.edits` are [version, startLine, endLine, insertedLineBreaks], each with the document version it
   * produced, and hold every line edit made after version `sync.since`. An anchor from before that, or one
   * newer than `to`, comes back as it is.
   */
  function mapAnchor(anchor, from, to, sync) {
    if (!anchor) return null;
    const known = !!sync && typeof from === 'number' && from >= sync.since;
    if (!known) return anchor;
    const edits = (sync.edits || []).filter((e) => e[0] > from && e[0] <= to).map((e) => e.slice(1));
    return { line: mapLine(anchor.line, edits), offset: anchor.offset };
  }

  /** The more recent of two saved places ({ anchor, version }); the first one when they are as recent. */
  function newerPlace(a, b) {
    if (!a || !b) return a || b || null;
    return b.version > a.version ? b : a;
  }

  /**
   * Which element anchors the viewport: the last one (document order) starting at or above
   * `viewTop`. `items` are [{ line, top }]; returns { line, offset } or null at the very top.
   */
  function pickAnchor(items, viewTop) {
    let best = null;
    for (const it of items) if (it.top <= viewTop + 1) best = it;
    if (!best) return null;
    const first = items.find((it) => it.line === best.line);
    return { line: best.line, offset: Math.max(0, viewTop - first.top) };
  }

  /** Index of the element to restore `line` to: first exact match, else the closest line above. */
  function findLine(items, line) {
    const exact = items.findIndex((it) => it.line === line);
    if (exact >= 0) return { index: exact, exact: true };
    let index = -1;
    items.forEach((it, i) => { if (it.line <= line && (index < 0 || it.line >= items[index].line)) index = i; });
    return { index, exact: false };
  }

  /** Stable keys from content signatures: the n-th element with the same signature gets `sig#n`. */
  function stableKeys(signatures) {
    const seen = new Map();
    return signatures.map((sig) => {
      const n = seen.get(sig) || 0;
      seen.set(sig, n + 1);
      return sig + '#' + n;
    });
  }

  /**
   * Saved UI state (key → value) brought over to the elements whose keys are now `keys` (document order); state of
   * keys no longer in the page is dropped. `previous[i]` is the key element i had when it was hydrated, if it is
   * left alone this time (outside the scope being hydrated), else null. An element left alone takes its own state
   * along when its key moved; the others pick up what was saved under their key, unless an element left alone had it.
   */
  function carryState(state, keys, previous) {
    const taken = new Set(previous.filter((k) => k !== null));
    const next = {};
    keys.forEach((key, i) => {
      let from = previous[i];
      if (from === null && !taken.has(key)) from = key;
      if (from !== null && from in state) next[key] = state[from];
    });
    return next;
  }

  /** Small LRU map for rendered diagrams, keyed by theme + source. */
  function lruCache(max) {
    const map = new Map();
    return {
      get(key) {
        if (!map.has(key)) return undefined;
        const v = map.get(key);
        map.delete(key);
        map.set(key, v);
        return v;
      },
      set(key, value) {
        map.delete(key);
        map.set(key, value);
        if (map.size > max) map.delete(map.keys().next().value);
      },
      get size() { return map.size; },
    };
  }

  const diagramKey = (theme, src) => theme + '\u0000' + src;

  /**
   * The title a Mermaid diagram gives itself, or '': `title:` in its front matter, `pie title …`, or a `title …`
   * line (gantt, journey, quadrant and XY charts). Mermaid draws it but does not name the SVG with it.
   */
  function diagramTitle(src) {
    const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
    let inConfig = false;
    for (const line of String(src || '').split(/\r?\n/)) {
      const t = line.trim();
      if (t === '---') { inConfig = !inConfig; continue; }
      const m = inConfig ? /^title:\s*(.+)$/.exec(t) : /^(?:pie\s+(?:showData\s+)?)?title\s+(.+)$/.exec(t);
      if (m && unquote(m[1])) return unquote(m[1]);
    }
    return '';
  }

  /**
   * The accessible name for a diagram's SVG (WCAG 1.1.1), in order: none when Mermaid named it from `accTitle:`
   * (`hasName`), the caption of the `:::figure` around it, the diagram's own title, else `fallback` ("Diagram").
   */
  function diagramName(hasName, caption, src, fallback) {
    if (hasName) return '';
    return String(caption || '').replace(/\s+/g, ' ').trim() || diagramTitle(src) || fallback;
  }

  // Built through the `doc` passed in, so tests can drive them with a small stand-in for the DOM.

  /** The tab a key moves focus to from `index` of `count`: arrows wrap, Home and End jump; -1 for other keys. */
  function tabKeyTarget(key, index, count) {
    if (key === 'ArrowRight') return (index + 1) % count;
    if (key === 'ArrowLeft') return (index - 1 + count) % count;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    return -1;
  }

  /** An id not used in the document yet (panes rendered by older versions have none). */
  const labelCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  /**
   * A label in the document's language: from the nearest data-smd-labels (JSON the renderer adds to documents with
   * a non-English `lang`), else the English text given.
   */
  function uiLabel(el, key, english) {
    const host = el && el.closest ? el.closest('[data-smd-labels]') : null;
    if (!host) return english;
    const raw = host.getAttribute('data-smd-labels');
    let entry = labelCache && labelCache.get(host);
    if (!entry || entry.raw !== raw) {
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      entry = { raw, parsed };
      if (labelCache) labelCache.set(host, entry);
    }
    const text = entry.parsed && entry.parsed[key];
    return typeof text === 'string' && text ? text : english;
  }

  function freshId(doc, prefix) {
    let n = 1;
    while (doc.getElementById(prefix + n)) n++;
    return prefix + n;
  }

  /** The tab button for a pane, which becomes the tab panel it controls. */
  function tabFor(doc, pane, i) {
    if (!pane.id) pane.id = freshId(doc, 'smd-tab-');
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.id = pane.id + '-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-controls', pane.id);
    btn.textContent = pane.getAttribute('data-title') || 'Tab ' + (i + 1);
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-labelledby', btn.id);
    pane.setAttribute('tabindex', '0');
    return btn;
  }

  /**
   * Put a tab bar in front of a group's panes: role=tablist of role=tab buttons with aria-selected and a roving
   * tabindex; arrow keys, Home and End move between them. Returns select(index, focus); `onChoose` hears the reader's choices.
   */
  function buildTabs(doc, tabs, panes, onChoose) {
    const bar = doc.createElement('div');
    bar.className = 'smd-tabbar';
    bar.setAttribute('role', 'tablist');
    const buttons = panes.map((pane, i) => tabFor(doc, pane, i));
    const select = (index, focus) => {
      panes.forEach((p, j) => p.classList.toggle('smd-active', index === j));
      buttons.forEach((b, j) => {
        b.setAttribute('aria-selected', String(index === j));
        b.setAttribute('tabindex', index === j ? '0' : '-1');
      });
      if (focus) buttons[index].focus();
    };
    const choose = (index, focus) => {
      select(index, focus);
      onChoose(index);
    };
    buttons.forEach((btn, i) => {
      btn.addEventListener('click', () => choose(i, false));
      bar.appendChild(btn);
    });
    bar.addEventListener('keydown', (e) => {
      const from = buttons.indexOf(e.target);
      const to = from < 0 ? -1 : tabKeyTarget(e.key, from, buttons.length);
      if (to < 0) return;
      e.preventDefault();
      choose(to, true);
    });
    tabs.insertBefore(bar, tabs.firstChild);
    tabs.classList.add('smd-js');
    return select;
  }

  /** The id a #fragment names, percent-decoded; a malformed escape is read as written instead of throwing. */
  function fragmentId(fragment) {
    try {
      return decodeURIComponent(fragment);
    } catch {
      return fragment;
    }
  }

  /** Leading Given/When/Then/And/But keyword of an acceptance line, or null. */
  function gwtKeyword(text) {
    const m = /^(\s*)(Given|When|Then|And|But)(\s+)/.exec(String(text || ''));
    return m ? { lead: m[1], word: m[2], kind: m[2].toLowerCase(), rest: text.slice(m[0].length), space: m[3] } : null;
  }

  /** Keep a fixed popover box inside viewport bounds. */
  function clampPopoverPos(rect, width, height, viewW, viewH) {
    const gap = 8;
    const left = Math.max(gap, Math.min(rect.left, viewW - width - gap));
    const below = rect.bottom + gap;
    const top = (below + height <= viewH - gap) ? below : Math.max(gap, rect.top - height - gap);
    return { left: Math.round(left), top: Math.round(top) };
  }

  if (typeof document === 'undefined') {
    if (typeof module === 'object' && module.exports) {
      module.exports = {
        fragmentId, gwtKeyword, clampPopoverPos,
        mapLine, mapAnchor, newerPlace, pickAnchor, findLine, stableKeys, carryState, lruCache, diagramKey, diagramTitle, diagramName, tabKeyTarget, buildTabs, uiLabel,
      };
    }
    return;
  }

  // acquireVsCodeApi() works once per page: the page's other scripts get this handle from window.smdRuntime.
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  // What the page is, from <body data-smd-mode>: the preview (the default, also exported HTML, sites and the
  // playground) or the Block Editor. Only the preview follows the editor's scrolling, keeps its scroll place and
  // reveals source lines on double-click.
  const mode = document.body?.dataset?.smdMode || 'preview';
  const isPreview = mode === 'preview';
  const html = document.documentElement;
  const svgCache = lruCache(100);
  let diagramSeq = 0;
  let reusedDiagrams = 0;
  // UI state kept across re-renders (and, in VS Code, across the panel being hidden):
  // active tab per tab group and user-toggled <details>, keyed by content, not position.
  const saved = (vscode && vscode.getState()) || {};
  const initialViewTab = document.body?.dataset?.smdInitialTab === 'graph' ? 'graph' : 'preview';
  const ui = {
    tabs: saved.tabs || {},
    open: saved.open || {},
    lens: saved.lens || 'all',
    viewTab: saved.viewTab || initialViewTab,
    graph: saved.graph || {
      families: { hierarchy: true, flow: false, semantic: true, refs: true },
      scope: 'all',
      zoom: 100,
      search: '',
      selected: '',
    },
  };
  // State the page's other scripts keep with the runtime's (setState() replaces the whole state).
  let appState = saved.app;
  // Where the page is: the anchor at the top of the viewport (null at the very top) and the document
  // version its line number belongs to. See "Scroll anchoring" below.
  let place = typeof saved.version === 'number' ? { anchor: saved.anchor || null, version: saved.version } : null;
  // Document version this page shows; the extension sends it with every render.
  let pageVersion = 0;
  // A place the page could not show yet: it has no layout (its frame isn't displayed or sized yet), or it
  // shows an older version of the document than the place was saved in.
  let intent = null;
  // How the page found its place when it loaded (reported to the extension's tests).
  let restoredFrom = 'none';

  const withApp = (state) => (appState === undefined ? state : { ...state, app: appState });

  function hasCustomGraphState(g) {
    if (!g || typeof g !== 'object') return false;
    if (g.scope && g.scope !== 'all') return true;
    if (g.zoom && g.zoom !== 100) return true;
    if (g.search || g.selected) return true;
    const f = g.families;
    return Boolean(f && (f.hierarchy === false || f.flow === true || f.semantic === false || f.refs === false));
  }

  function saveState() {
    if (!vscode) return;
    if (!isPreview) {
      vscode.setState(withApp({ tabs: ui.tabs, open: ui.open }));
      return;
    }
    const at = place || { anchor: null, version: pageVersion };
    const next = { anchor: at.anchor, version: at.version, tabs: ui.tabs, open: ui.open };
    if (ui.lens && ui.lens !== 'all') next.lens = ui.lens;
    if (ui.viewTab && ui.viewTab !== 'preview') next.viewTab = ui.viewTab;
    if (hasCustomGraphState(ui.graph)) next.graph = ui.graph;
    vscode.setState(withApp(next));
    // The extension keeps a copy for a page that comes back without its state, and drops the edits this place includes.
    vscode.postMessage({ type: 'position', anchor: at.anchor, version: at.version });
  }

  function currentTheme() {
    const pref = html.getAttribute('data-smd-theme-pref') || 'auto';
    if (pref === 'light' || pref === 'dark') return pref;
    const b = document.body.classList;
    if (b.contains('vscode-high-contrast-light') || b.contains('vscode-light')) return 'light';
    if (b.contains('vscode-dark') || b.contains('vscode-high-contrast')) return 'dark';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme() {
    const theme = currentTheme();
    const changed = html.getAttribute('data-smd-theme') !== theme;
    html.setAttribute('data-smd-theme', theme);
    return changed;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  const panesOf = (tabs) => Array.from(tabs.children).filter((el) => el.classList.contains('smd-tab'));
  // Hydrating a scope (the whole page, or one block in the Block Editor) builds what is inside it. Keys are
  // counted over the whole page, so an element's key can move when one before it changes; saved state of the
  // elements outside the scope moves with them (carryState).
  const inScope = (scope, el) => scope === document || scope.contains(el);
  /** The key each tab group had when it was last keyed. */
  const tabKeys = new WeakMap();

  function initTabs(scope) {
    const groups = Array.from(document.querySelectorAll('.smd-tabs'));
    const keys = stableKeys(groups.map((g) => 'tabs:' + panesOf(g).map((p) => p.getAttribute('data-title') || '').join('\u0001')));
    ui.tabs = carryState(ui.tabs, keys, groups.map((g) => (inScope(scope, g) ? null : tabKeys.get(g) ?? null)));
    groups.forEach((tabs, groupIndex) => {
      tabKeys.set(tabs, keys[groupIndex]);
      if (!inScope(scope, tabs) || tabs.classList.contains('smd-js')) return;
      const panes = panesOf(tabs);
      if (!panes.length) return;
      const select = buildTabs(document, tabs, panes, (i) => {
        ui.tabs[tabKeys.get(tabs)] = i;
        saveState();
        refreshScrollers();
      });
      select(Math.min(ui.tabs[keys[groupIndex]] || 0, panes.length - 1));
    });
  }

  // Open/closed <details> (collapsible callouts, details, agent blocks)
  const DETAILS_KEY = 'data-smd-key';

  /** A <details> being hydrated: remember its source default, and reopen or close it as the reader left it. */
  function restoreDetails(d, key, state, live) {
    d.setAttribute(DETAILS_KEY, key);
    d.setAttribute('data-smd-default', d.open ? 'open' : 'closed');
    // A user toggle wins only while the source default it overrode is unchanged.
    if (state && state[0] === d.open) {
      d.open = state[1];
      live[key] = state;
    }
  }

  function initDetails(scope) {
    const all = Array.from(document.querySelectorAll('details'));
    const keys = stableKeys(all.map((d) => {
      const summary = d.querySelector(':scope > summary');
      return 'details:' + (summary ? summary.textContent.trim() : '');
    }));
    const outside = all.map((d) => !inScope(scope, d));
    const carried = carryState(ui.open, keys, all.map((d, i) => (outside[i] ? d.getAttribute(DETAILS_KEY) : null)));
    const live = {};
    all.forEach((d, i) => {
      const key = keys[i];
      if (!outside[i]) {
        restoreDetails(d, key, carried[key], live);
        return;
      }
      // Left as it is, under its new key if it has been hydrated before.
      if (d.hasAttribute(DETAILS_KEY)) d.setAttribute(DETAILS_KEY, key);
      if (carried[key]) live[key] = carried[key];
    });
    ui.open = live;
  }

  document.addEventListener('toggle', (e) => {
    const d = e.target;
    const key = d && d.getAttribute && d.getAttribute(DETAILS_KEY);
    if (!key) return;
    const dflt = d.getAttribute('data-smd-default') === 'open';
    if (d.open === dflt) delete ui.open[key];
    else ui.open[key] = [dflt, d.open];
    saveState();
    refreshScrollers();
  }, true);

  let liveRegion = null;

  /** Tell screen readers something without moving focus (a polite live region, created before it is needed). */
  function announce(text) {
    if (!liveRegion) return;
    liveRegion.textContent = '';
    setTimeout(() => { liveRegion.textContent = text; }, 50);
  }

  function ensureLiveRegion() {
    if (liveRegion) return;
    liveRegion = document.createElement('div');
    liveRegion.className = 'smd-sr-only';
    liveRegion.setAttribute('role', 'status');
    document.body.appendChild(liveRegion);
  }

  function addCopyButtons(scope) {
    const blocks = scope.querySelectorAll('.smd-code');
    if (blocks.length) ensureLiveRegion();
    blocks.forEach((block) => {
      if (block.querySelector('.smd-copy')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'smd-copy';
      const copy = uiLabel(block, 'copy', 'Copy');
      btn.textContent = copy;
      btn.setAttribute('aria-label', uiLabel(block, 'copyCode', 'Copy code'));
      btn.addEventListener('click', () => {
        const code = block.querySelector('code');
        if (!code || !navigator.clipboard) return;
        navigator.clipboard.writeText(code.textContent || '').then(() => {
          btn.textContent = uiLabel(block, 'copied', 'Copied');
          announce(uiLabel(block, 'codeCopied', 'Code copied'));
          setTimeout(() => (btn.textContent = copy), 1200);
        });
      });
      block.appendChild(btn);
    });
  }

  // Code, tables, diagrams and math wider than the page scroll sideways; a keyboard can scroll them once focused.
  const SCROLLERS = '.smd-code pre, .smd-table-wrap, .smd-diagram, .smd-flow-viewport, .smd-math-block, .smd-risk-matrix-wrap';
  let scrollersTimer;

  function refreshScrollers() {
    clearTimeout(scrollersTimer);
    scrollersTimer = setTimeout(() => {
      document.querySelectorAll(SCROLLERS).forEach((el) => {
        if (el.scrollWidth > el.clientWidth + 1) el.setAttribute('tabindex', '0');
        else if (el.getAttribute('tabindex') === '0') el.removeAttribute('tabindex');
      });
    }, 100);
  }
  window.addEventListener('resize', refreshScrollers);

  const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function cssVar(name) {
    return getComputedStyle(html).getPropertyValue(name).trim();
  }

  /** Blend two #rrggbb colors; t = weight of `a`. */
  function mix(a, b, t) {
    const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return a;
    const [x, y] = [p(a), p(b)];
    return '#' + x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
  }

  /** Derive Mermaid colors from the document palette so diagrams match the page and theme. */
  function mermaidTheme(dark) {
    const bg = cssVar('--smd-bg');
    const fg = cssVar('--smd-fg');
    const muted = cssVar('--smd-fg-muted');
    const border = cssVar('--smd-border');
    const surface = cssVar('--smd-surface');
    const c = (n) => cssVar('--smd-' + n);
    const soft = (n) => mix(c(n), surface, dark ? 0.28 : 0.16);
    const pies = ['indigo', 'teal', 'amber', 'pink', 'blue', 'green', 'orange', 'purple', 'cyan', 'red', 'yellow', 'gray'];
    const vars = {
      darkMode: dark,
      background: surface,
      fontFamily: getComputedStyle(document.body).fontFamily,
      fontSize: '14px',
      primaryColor: soft('indigo'),
      primaryBorderColor: c('indigo'),
      primaryTextColor: fg,
      secondaryColor: soft('teal'),
      secondaryBorderColor: c('teal'),
      secondaryTextColor: fg,
      tertiaryColor: soft('amber'),
      tertiaryBorderColor: c('amber'),
      tertiaryTextColor: fg,
      lineColor: muted,
      textColor: fg,
      mainBkg: soft('indigo'),
      nodeBorder: c('indigo'),
      clusterBkg: bg,
      clusterBorder: border,
      edgeLabelBackground: surface,
      titleColor: fg,
      actorBkg: soft('indigo'),
      actorBorder: c('indigo'),
      actorTextColor: fg,
      actorLineColor: muted,
      signalColor: fg,
      signalTextColor: fg,
      labelBoxBkgColor: soft('teal'),
      labelBoxBorderColor: c('teal'),
      labelTextColor: fg,
      noteBkgColor: soft('amber'),
      noteBorderColor: c('amber'),
      noteTextColor: fg,
      pieStrokeColor: surface,
      pieStrokeWidth: '2px',
      pieOuterStrokeColor: border,
      pieOuterStrokeWidth: '1px',
      pieTitleTextColor: fg,
      pieSectionTextColor: dark ? bg : '#ffffff',
      pieLegendTextColor: fg,
      pieOpacity: '0.9',
    };
    pies.forEach((n, i) => { vars['pie' + (i + 1)] = c(n); });
    pies.forEach((n, i) => { vars['cScale' + i] = soft(n); });
    return vars;
  }

  /** Whether an element is named by aria-label, by aria-labelledby with text, or by an SVG <title> of its own. */
  function hasAccessibleName(el) {
    if ((el.getAttribute('aria-label') || '').trim()) return true;
    const ids = (el.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    if (ids.some((id) => { const t = document.getElementById(id); return !!(t && t.textContent.trim()); })) return true;
    const title = el.querySelector(':scope > title');
    return !!(title && title.textContent.trim());
  }

  /**
   * Give a rendered diagram a text alternative (WCAG 1.1.1): a name (see diagramName) and, unless Mermaid has one
   * from `accDescr:`, the diagram's source as its description, since the SVG replaced the source on the page.
   */
  function describeDiagram(host, src) {
    const svg = host.querySelector(':scope > svg');
    if (!svg) return;
    if (!svg.getAttribute('role')) svg.setAttribute('role', 'img');
    const figure = host.closest('figure');
    const caption = figure && figure.querySelector(':scope > figcaption');
    const name = diagramName(hasAccessibleName(svg), caption && caption.textContent, src, uiLabel(host, 'diagram', 'Diagram'));
    if (name) svg.setAttribute('aria-label', name);
    if (!svg.hasAttribute('aria-describedby') && !svg.querySelector(':scope > desc')) {
      const desc = document.createElementNS('http://www.w3.org/2000/svg', 'desc');
      desc.textContent = uiLabel(host, 'diagramSource', 'Diagram source') + ': ' + src;
      svg.insertBefore(desc, svg.firstChild);
    }
  }

  /** `heights`: previous height of the diagram at each position, held while a changed one renders. */
  async function renderDiagrams(scope, heights) {
    const hosts = Array.from(scope.querySelectorAll('.smd-diagram'));
    if (!hosts.length) return;
    if (typeof mermaid === 'undefined') {
      hosts.forEach((h) => h.setAttribute('title', uiLabel(h, 'mermaidMissing', 'Mermaid is not loaded — showing diagram source.')));
      return;
    }
    const theme = currentTheme();
    // Unchanged diagrams reuse their SVG synchronously, so they never flash back to source.
    const pending = [];
    reusedDiagrams = 0;
    hosts.forEach((host, i) => {
      const pre = host.querySelector('pre.smd-mermaid');
      const src = pre ? pre.textContent : host.getAttribute('data-src');
      if (!src) return;
      host.setAttribute('data-src', src);
      const key = diagramKey(theme, src);
      const svg = svgCache.get(key);
      if (svg !== undefined) {
        host.innerHTML = svg;
        describeDiagram(host, src);
        reusedDiagrams++;
        return;
      }
      if (heights && heights[i]) {
        // Hold the space the diagram at this position took, so the page doesn't jump while it renders.
        host.classList.add('smd-diagram-pending');
        host.style.height = heights[i] + 'px';
      }
      pending.push({ host, src, key });
    });
    if (!pending.length) return;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      themeVariables: mermaidTheme(theme === 'dark'),
    });
    for (const { host, src, key } of pending) {
      const id = 'smd-mermaid-' + ++diagramSeq;
      try {
        const { svg } = await mermaid.render(id, src);
        svgCache.set(key, svg);
        host.innerHTML = svg;
        describeDiagram(host, src);
      } catch (err) {
        const stray = document.getElementById('d' + id);
        if (stray) stray.remove();
        host.innerHTML =
          '<pre class="smd-mermaid">' + escapeHtml(src) + '</pre>' +
          '<span class="smd-error">' + escapeHtml(uiLabel(host, 'diagramError', 'Diagram error')) + ': ' + escapeHtml((err && err.message) || err) + '</span>';
      }
      host.classList.remove('smd-diagram-pending');
      host.style.height = '';
    }
  }

  const diagramHeights = () => Array.from(document.querySelectorAll('.smd-diagram')).map((h) => h.getBoundingClientRect().height);

  function rerenderDiagrams() {
    const a = captureAnchor();
    const heights = diagramHeights();
    document.querySelectorAll('.smd-diagram[data-src]').forEach((host) => {
      host.innerHTML = '<pre class="smd-mermaid">' + escapeHtml(host.getAttribute('data-src')) + '</pre>';
    });
    keepAnchor(a, renderDiagrams(document, heights));
  }

  // ---------- Phase 1 preview UX: GWT badges, do/dont pairing, ref popovers, lens bar ----------

  /** Style leading Given/When/Then/And/But keywords in :::acceptance bodies without altering source or parser rules. */
  function initAcceptanceGwt(scope) {
    (scope || document).querySelectorAll('.smd-acceptance .smd-block-body p, .smd-acceptance .smd-block-body li').forEach((el) => {
      if (el.dataset.smdGwtDone) return;
      el.dataset.smdGwtDone = '1';
      let lineStart = true;
      const nodes = Array.from(el.childNodes);
      for (const node of nodes) {
        if (node.nodeType === 1 && node.tagName === 'BR') { lineStart = true; continue; }
        if (node.nodeType !== 3) { lineStart = false; continue; }
        const raw = node.nodeValue || '';
        const lines = raw.split('\n');
        let changed = false;
        const frag = document.createDocumentFragment();
        lines.forEach((line, idx) => {
          if (idx > 0) { frag.appendChild(document.createTextNode('\n')); lineStart = true; }
          const kw = lineStart ? gwtKeyword(line) : null;
          if (kw) {
            changed = true;
            if (kw.lead) frag.appendChild(document.createTextNode(kw.lead));
            const span = document.createElement('span');
            span.className = 'smd-gwt smd-gwt-' + (kw.kind === 'but' ? 'and' : kw.kind);
            span.textContent = kw.word;
            frag.appendChild(span);
            frag.appendChild(document.createTextNode(kw.space + kw.rest));
            lineStart = false;
          } else {
            frag.appendChild(document.createTextNode(line));
            if (line.trim()) lineStart = false;
          }
        });
        if (changed && node.parentNode) node.parentNode.replaceChild(frag, node);
      }
    });
  }

  /** Wrap adjacent :::example{kind=do} and :::example{kind=dont} siblings side-by-side on wide viewports. */
  function initExamplePairs(scope) {
    (scope || document).querySelectorAll('.smd-example-do, .smd-example-dont').forEach((el) => {
      if (!el.parentElement || el.parentElement.classList.contains('smd-example-pair')) return;
      const next = el.nextElementSibling;
      if (!next) return;
      const isPair =
        (el.classList.contains('smd-example-do') && next.classList.contains('smd-example-dont')) ||
        (el.classList.contains('smd-example-dont') && next.classList.contains('smd-example-do'));
      if (!isPair) return;
      const pair = document.createElement('div');
      pair.className = 'smd-example-pair';
      el.parentElement.insertBefore(pair, el);
      pair.appendChild(el);
      pair.appendChild(next);
    });
  }

  /** Mark sibling nodes inside an {agent=skip} heading section so the preview lens can dim the whole section. */
  function markSkipSections(root) {
    root.querySelectorAll('[data-smd-skip-section]').forEach((el) => el.removeAttribute('data-smd-skip-section'));
    root.querySelectorAll('h1[data-agent="skip"], h2[data-agent="skip"], h3[data-agent="skip"], h4[data-agent="skip"], h5[data-agent="skip"], h6[data-agent="skip"]').forEach((h) => {
      const level = Number(h.tagName.slice(1));
      h.setAttribute('data-smd-skip-section', 'true');
      let sib = h.nextElementSibling;
      while (sib) {
        if (/^H[1-6]$/.test(sib.tagName) && Number(sib.tagName.slice(1)) <= level) break;
        sib.setAttribute('data-smd-skip-section', 'true');
        sib = sib.nextElementSibling;
      }
    });
  }

  /** Mark triage-relevant items for the Open & overdue lens. */
  function markTriageItems(root) {
    root.querySelectorAll('[data-smd-triage]').forEach((el) => el.removeAttribute('data-smd-triage'));
    const selector = [
      '.smd-callout-question:not(:has(.smd-pill-status-answered)):not(:has(.smd-pill-status-incorporated)):not(:has(.smd-pill-status-withdrawn))',
      '.smd-assumption-unvalidated',
      '.smd-evidence-fail',
      '.smd-limitation-open',
      '.smd-review-open',
      '.smd-review-stale',
      '.smd-gate-blocked',
      '.smd-task:has(.smd-due-overdue)',
      '.smd-due-overdue',
    ].join(', ');
    try {
      root.querySelectorAll(selector).forEach((el) => el.setAttribute('data-smd-triage', 'true'));
    } catch {
      // Fallback for engines without :has()
      root.querySelectorAll('.smd-callout-question, .smd-assumption-unvalidated, .smd-evidence-fail, .smd-limitation-open, .smd-review-open, .smd-review-stale, .smd-due-overdue').forEach((el) => el.setAttribute('data-smd-triage', 'true'));
    }
  }

  function applyLens(root, lens) {
    ui.lens = lens || 'all';
    if (ui.lens === 'all') root.removeAttribute('data-smd-lens');
    else root.setAttribute('data-smd-lens', ui.lens);
    const bar = root.querySelector('.smd-lens-bar');
    if (bar) {
      bar.querySelectorAll('button[data-lens]').forEach((b) => {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-lens') === ui.lens));
      });
    }
  }

  /** Collapsible preview lens bar (only in preview mode, only when semantic/audience/triage cues exist). */
  function initLensBar(scope) {
    if (!isPreview) return;
    const host = scope || document;
    const docs = host.querySelectorAll ? host.querySelectorAll('.smd-doc') : [];
    const root = docs[0] || (document.querySelectorAll ? document.querySelectorAll('.smd-doc')[0] : null);
    if (!root || typeof root.querySelector !== 'function') return;
    markSkipSections(root);
    markTriageItems(root);
    const hasCues = root.querySelector('.smd-human, [data-smd-skip-section], .smd-agent, .smd-constraint, .smd-non-goals, .smd-callout-danger, [data-smd-triage]');
    const existing = root.querySelector('.smd-lens-bar');
    if (!hasCues) {
      if (existing) existing.remove();
      root.removeAttribute('data-smd-lens');
      return;
    }
    if (!existing) {
      const bar = document.createElement('div');
      bar.className = 'smd-lens-bar smd-u-no-print';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Preview lens');
      const labelEl = document.createElement('span');
      labelEl.className = 'smd-lens-label';
      labelEl.textContent = 'Lens';
      bar.appendChild(labelEl);
      const modes = [
        ['all', 'All'],
        ['agent', 'Agent scope'],
        ['triage', 'Open & overdue'],
        ['rules', 'Constraints & rules'],
      ];
      modes.forEach(([id, text]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'smd-lens-btn';
        btn.setAttribute('data-lens', id);
        btn.setAttribute('aria-pressed', String(ui.lens === id));
        btn.textContent = text;
        btn.addEventListener('click', () => {
          applyLens(root, id);
          saveState();
          announce('Preview lens: ' + text);
        });
        bar.appendChild(btn);
      });
      const header = root.querySelector(':scope > .smd-doc-header');
      if (header && header.nextSibling) root.insertBefore(bar, header.nextSibling);
      else root.insertBefore(bar, root.firstChild);
    }
    applyLens(root, ui.lens);
  }

  /** Rich hover/focus popover card for internal :ref[id] and id-attribute links. */
  let refPopover = null;
  let refPopoverLink = null;
  let refHideTimer = null;

  function ensureRefPopover() {
    if (refPopover && document.body.contains(refPopover)) return refPopover;
    refPopover = document.createElement('div');
    refPopover.id = 'smd-ref-popover';
    refPopover.className = 'smd-ref-popover smd-u-no-print';
    refPopover.setAttribute('role', 'tooltip');
    refPopover.hidden = true;
    document.body.appendChild(refPopover);
    return refPopover;
  }

  function hideRefPopover() {
    clearTimeout(refHideTimer);
    if (refPopover) refPopover.hidden = true;
    if (refPopoverLink) {
      refPopoverLink.removeAttribute('aria-describedby');
      refPopoverLink = null;
    }
  }

  function showRefPopover(link) {
    const href = link.getAttribute('href') || '';
    if (!href.startsWith('#')) return;
    const id = fragmentId(href.slice(1));
    const target = id ? document.getElementById(id) : null;
    if (!target) return;
    const pop = ensureRefPopover();
    const kind = target.querySelector('.smd-block-kind, .smd-decision-label, .smd-api-method')?.textContent?.trim()
      || (/^H[1-6]$/.test(target.tagName) ? 'Section' : target.classList.contains('smd-risk') ? 'Risk' : '');
    const title = target.querySelector('.smd-block-title, .smd-decision-title, .smd-risk-title, .smd-api-path, .smd-callout-title')?.textContent?.trim()
      || (/^H[1-6]$/.test(target.tagName) ? target.textContent.trim() : '');
    const bodyEl = target.querySelector('.smd-block-body, .smd-decision-body, .smd-risk-body, .smd-callout-body, .smd-api-body');
    const bodyText = bodyEl ? bodyEl.textContent.replace(/\s+/g, ' ').trim() : '';
    const snippet = bodyText.length > 180 ? bodyText.slice(0, 177) + '…' : bodyText;
    const pills = Array.from(target.querySelectorAll(':scope > .smd-block-head .smd-pill, :scope > .smd-block-head .smd-priority, :scope > .smd-decision-head .smd-decision-status'))
      .map((p) => p.textContent.trim()).filter(Boolean).slice(0, 3);
    if (!title && !snippet) return;
    clearTimeout(refHideTimer);
    pop.innerHTML =
      '<div class="smd-ref-popover-head">' +
      (kind ? '<span class="smd-ref-popover-kind">' + escapeHtml(kind) + '</span>' : '') +
      '<span class="smd-ref-popover-id">' + escapeHtml(id) + '</span>' +
      pills.map((p) => '<span class="smd-ref-popover-pill">' + escapeHtml(p) + '</span>').join('') +
      '</div>' +
      (title ? '<div class="smd-ref-popover-title">' + escapeHtml(title) + '</div>' : '') +
      (snippet ? '<div class="smd-ref-popover-body">' + escapeHtml(snippet) + '</div>' : '');
    pop.hidden = false;
    const linkRect = link.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const pos = clampPopoverPos(linkRect, popRect.width || 280, popRect.height || 96, window.innerWidth, window.innerHeight);
    pop.style.left = pos.left + 'px';
    pop.style.top = pos.top + 'px';
    if (refPopoverLink && refPopoverLink !== link) refPopoverLink.removeAttribute('aria-describedby');
    refPopoverLink = link;
    link.setAttribute('aria-describedby', pop.id);
  }

  document.addEventListener('mouseover', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a.smd-ref[href^="#"]') : null;
    if (a) showRefPopover(a);
  });
  document.addEventListener('mouseout', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a.smd-ref[href^="#"]') : null;
    if (a && a === refPopoverLink) refHideTimer = setTimeout(hideRefPopover, 120);
  });
  document.addEventListener('focusin', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a.smd-ref[href^="#"]') : null;
    if (a) showRefPopover(a);
  });
  document.addEventListener('focusout', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a.smd-ref[href^="#"]') : null;
    if (a && a === refPopoverLink) hideRefPopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && refPopover && !refPopover.hidden) hideRefPopover();
  });

  // ---------- Phases 3–4 preview widgets: alternatives, compare, schema JSON copy, live gate counters ----------

  /** Style leading + / - pro/con list items inside :::option blocks and add a Cards/Table view toggle on ::::alternatives. */
  function initAlternatives(scope) {
    (scope || document).querySelectorAll('.smd-option .smd-block-body li').forEach((li) => {
      if (li.dataset.smdProCon) return;
      li.dataset.smdProCon = '1';
      const txt = (li.textContent || '').trimStart();
      if (txt.startsWith('+ ')) li.classList.add('smd-option-pro');
      else if (txt.startsWith('- ') || txt.startsWith('− ')) li.classList.add('smd-option-con');
    });
    (scope || document).querySelectorAll('.smd-alternatives').forEach((alt) => {
      const head = alt.querySelector && alt.querySelector(':scope > .smd-alternatives-head');
      if (!head || head.querySelector('.smd-view-toggle')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'smd-view-toggle smd-u-no-print';
      btn.textContent = 'Table view';
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        const table = alt.classList.toggle('smd-alternatives-table');
        btn.setAttribute('aria-pressed', String(table));
        btn.textContent = table ? 'Card view' : 'Table view';
      });
      head.appendChild(btn);
    });
  }

  /** Split / Toggle switcher on ::::compare containers. */
  function initCompare(scope) {
    (scope || document).querySelectorAll('.smd-compare').forEach((cmp) => {
      if (cmp.querySelector && cmp.querySelector(':scope > .smd-compare-bar')) return;
      const panes = Array.from(cmp.querySelectorAll(':scope > .smd-compare-panes > .smd-compare-pane'));
      if (panes.length < 2) return;
      const bar = document.createElement('div');
      bar.className = 'smd-compare-bar smd-u-no-print';
      const splitBtn = document.createElement('button');
      splitBtn.type = 'button';
      splitBtn.className = 'smd-compare-btn';
      const setMode = (modeName, activeIdx) => {
        cmp.classList.toggle('smd-compare-split', modeName === 'split');
        cmp.classList.toggle('smd-compare-toggle', modeName === 'toggle');
        splitBtn.textContent = modeName === 'split' ? 'Toggle view' : 'Split view';
        splitBtn.setAttribute('aria-pressed', String(modeName === 'toggle'));
        panes.forEach((p, idx) => p.classList.toggle('smd-compare-active', modeName === 'split' || idx === activeIdx));
        bar.querySelectorAll('[data-pane]').forEach((b) => {
          b.hidden = modeName === 'split';
          b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-pane')) === activeIdx));
        });
      };
      let active = 0;
      panes.forEach((p, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'smd-compare-btn';
        b.setAttribute('data-pane', String(idx));
        b.textContent = p.getAttribute('data-title') || (idx === 0 ? 'Before' : 'After');
        b.addEventListener('click', () => { active = idx; setMode('toggle', active); });
        bar.appendChild(b);
      });
      splitBtn.addEventListener('click', () => {
        const next = cmp.classList.contains('smd-compare-toggle') ? 'split' : 'toggle';
        setMode(next, active);
      });
      bar.appendChild(splitBtn);
      const panesEl = cmp.querySelector(':scope > .smd-compare-panes');
      if (panesEl) cmp.insertBefore(bar, panesEl);
      setMode(cmp.getAttribute('data-compare-mode') === 'toggle' ? 'toggle' : 'split', 0);
    });
  }

  /** Build a JSON skeleton object from a nested UL inside :::schema. */
  function schemaSkeleton(ul) {
    const obj = {};
    if (!ul) return obj;
    Array.from(ul.children).forEach((li) => {
      if (li.tagName !== 'LI') return;
      const codes = Array.from(li.querySelectorAll(':scope > code, :scope > p > code')).map((c) => c.textContent.trim()).filter(Boolean);
      const key = codes[0];
      if (!key) return;
      const type = (codes[1] || '').toLowerCase();
      const childUl = li.querySelector(':scope > ul');
      if (childUl) {
        obj[key] = type.includes('array') || type.includes('[]') ? [schemaSkeleton(childUl)] : schemaSkeleton(childUl);
      } else if (/int|num|float|double|decimal/.test(type)) {
        obj[key] = 0;
      } else if (/bool/.test(type)) {
        obj[key] = false;
      } else if (/array|\[\]/.test(type)) {
        obj[key] = [];
      } else if (/object|map|record/.test(type)) {
        obj[key] = {};
      } else {
        obj[key] = '';
      }
    });
    return obj;
  }

  function initSchemaWidgets(scope) {
    (scope || document).querySelectorAll('.smd-schema').forEach((box) => {
      const head = box.querySelector && box.querySelector(':scope > .smd-block-head');
      const rootUl = box.querySelector && box.querySelector(':scope > .smd-block-body > ul');
      if (!head || !rootUl || head.querySelector('.smd-schema-copy')) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'smd-view-toggle smd-schema-copy smd-u-no-print';
      btn.textContent = 'Copy JSON';
      btn.addEventListener('click', () => {
        const json = JSON.stringify(schemaSkeleton(rootUl), null, 2);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(json).then(() => {
            btn.textContent = 'Copied';
            announce('JSON skeleton copied');
            setTimeout(() => { btn.textContent = 'Copy JSON'; }, 1500);
          }).catch(() => undefined);
        }
      });
      head.appendChild(btn);
    });
  }

  /** Live checkbox counter updates on :::gate containers in preview. */
  function updateGateCounter(gate) {
    const boxes = Array.from(gate.querySelectorAll('.smd-task-box'));
    const counter = gate.querySelector && gate.querySelector(':scope > .smd-block-head .smd-gate-counter');
    if (!counter || !boxes.length) return;
    const checked = boxes.filter((b) => b.checked).length;
    counter.textContent = checked + '/' + boxes.length;
    counter.setAttribute('data-gate-checked', String(checked));
    counter.setAttribute('data-gate-total', String(boxes.length));
  }

  function initGateCounters(scope) {
    (scope || document).querySelectorAll('.smd-gate').forEach((gate) => {
      if (gate.dataset.smdGateBound) return;
      gate.dataset.smdGateBound = '1';
      gate.addEventListener('change', (e) => {
        if (e.target && e.target.classList && e.target.classList.contains('smd-task-box')) updateGateCounter(gate);
      });
    });
  }

  // ---------- Preview | Graph top view switcher & interactive Semantic Graph Explorer ----------

  function requestRevealLine(line) {
    if (typeof line !== 'number' || !Number.isFinite(line) || line < 0) return;
    if (vscode) vscode.postMessage({ type: 'revealLine', line });
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('smd-reveal-line', { detail: { line } }));
    }
  }

  function findViewBar() {
    if (document.querySelector) return document.querySelector('.smd-preview-viewbar');
    const list = document.querySelectorAll ? document.querySelectorAll('.smd-preview-viewbar') : [];
    return list[0] || null;
  }

  function selectPreviewViewTab(tabName, focusTab) {
    const bar = findViewBar();
    const previewRoot = document.getElementById ? document.getElementById('smd-root') : null;
    const graphRoot = document.getElementById ? document.getElementById('smd-graph-root') : null;
    if (!bar || !previewRoot || !graphRoot) return;
    const isGraph = tabName === 'graph';
    ui.viewTab = isGraph ? 'graph' : 'preview';
    previewRoot.hidden = isGraph;
    graphRoot.hidden = !isGraph;
    const btns = Array.from(bar.querySelectorAll('[role="tab"]'));
    btns.forEach((btn) => {
      const match = btn.getAttribute('data-view-tab') === ui.viewTab;
      btn.setAttribute('aria-selected', String(match));
      btn.setAttribute('tabindex', match ? '0' : '-1');
      if (focusTab && match) btn.focus();
    });
    saveState();
  }

  function initPreviewViewTabs() {
    const bar = findViewBar();
    if (!bar) return;
    if (!bar.dataset.smdBound) {
      bar.dataset.smdBound = '1';
      const btns = Array.from(bar.querySelectorAll('[role="tab"]'));
      btns.forEach((btn) => {
        btn.addEventListener('click', () => {
          selectPreviewViewTab(btn.getAttribute('data-view-tab') || 'preview', false);
        });
      });
      bar.addEventListener('keydown', (e) => {
        const from = btns.indexOf(e.target);
        const to = from < 0 ? -1 : tabKeyTarget(e.key, from, btns.length);
        if (to < 0) return;
        e.preventDefault();
        selectPreviewViewTab(btns[to].getAttribute('data-view-tab') || 'preview', true);
      });
    }
    selectPreviewViewTab(ui.viewTab, false);
  }

  function initGraphExplorer(scope) {
    const host = scope || document;
    const views = host.classList && host.classList.contains('smd-gview')
      ? [host]
      : (host.querySelectorAll ? Array.from(host.querySelectorAll('.smd-gview')) : []);
    views.forEach((gview) => {
      if (gview.dataset.smdGviewBound) return;
      gview.dataset.smdGviewBound = '1';
      if (!ui.graph || typeof ui.graph !== 'object') {
        ui.graph = { families: { hierarchy: true, flow: false, semantic: true, refs: true }, scope: 'all', zoom: 100, search: '', selected: '' };
      }
      if (!ui.graph.families) ui.graph.families = { hierarchy: true, flow: false, semantic: true, refs: true };

      const svg = gview.querySelector('.smd-gview-svg');
      const canvas = gview.querySelector('.smd-gview-canvas');
      const inspector = gview.querySelector('.smd-gview-inspector');
      const searchInput = gview.querySelector('.smd-gview-search');
      const visibleEdgesEl = gview.querySelector('.smd-gview-visible-edges');
      const zoomReadout = gview.querySelector('.smd-gview-zoom-readout');
      const nodes = Array.from(gview.querySelectorAll('.smd-gview-node'));
      const edges = Array.from(gview.querySelectorAll('.smd-gview-edge'));
      const nodeMap = new Map(nodes.map((n) => [n.getAttribute('data-node-key') || '', n]));

      const baseW = Number((svg && svg.getAttribute('data-base-width')) || 800);
      const baseH = Number((svg && svg.getAttribute('data-base-height')) || 500);

      function nodeMatchesScope(node) {
        const sc = ui.graph.scope || 'all';
        if (sc === 'all') return true;
        const cat = node.getAttribute('data-node-category');
        if (cat === 'root') return true;
        if (sc === 'structure') return cat === 'section' || Boolean(node.getAttribute('data-node-display-id'));
        if (sc === 'semantic') return cat === 'semantic';
        return true;
      }

      function applyZoom() {
        const z = Math.max(50, Math.min(200, Number(ui.graph.zoom) || 100));
        ui.graph.zoom = z;
        if (svg) {
          svg.setAttribute('width', String(Math.round((baseW * z) / 100)));
          svg.setAttribute('height', String(Math.round((baseH * z) / 100)));
        }
        if (zoomReadout) zoomReadout.textContent = z + '%';
      }

      function renderInspector(selectedNode, visibleEdgeList) {
        if (!inspector) return;
        if (!selectedNode) {
          const p = document.createElement('p');
          p.className = 'smd-gview-inspector-hint';
          p.textContent = 'Click any node to inspect its 1-hop incoming and outgoing edges, weights, and source location. Double-click a node to jump directly to its source line.';
          inspector.replaceChildren(p);
          return;
        }

        const key = selectedNode.getAttribute('data-node-key') || '';
        const badgeText = selectedNode.getAttribute('data-node-badge') || '';
        const dispId = selectedNode.getAttribute('data-node-display-id') || '';
        const statusText = selectedNode.getAttribute('data-node-status') || '';
        const titleText = selectedNode.getAttribute('data-node-title') || key;
        const rawLine = selectedNode.getAttribute('data-node-line');
        const lineNum = rawLine !== null && rawLine !== '' ? Number(rawLine) : null;
        const anchor = selectedNode.getAttribute('data-node-anchor') || '';

        const frag = document.createDocumentFragment();
        const head = document.createElement('div');
        head.className = 'smd-gview-insp-head';

        const badge = document.createElement('span');
        badge.className = 'smd-gview-insp-badge';
        badge.textContent = dispId ? badgeText + ' · #' + dispId : badgeText;
        head.appendChild(badge);

        if (statusText) {
          const st = document.createElement('span');
          st.className = 'smd-gview-stat';
          st.textContent = statusText;
          head.appendChild(st);
        }
        if (lineNum !== null) {
          const ln = document.createElement('span');
          ln.className = 'smd-gview-stat';
          ln.textContent = 'L' + (lineNum + 1);
          head.appendChild(ln);
        }
        frag.appendChild(head);

        const titleEl = document.createElement('p');
        titleEl.className = 'smd-gview-insp-title';
        titleEl.textContent = titleText;
        frag.appendChild(titleEl);

        const actions = document.createElement('div');
        actions.className = 'smd-gview-insp-actions';
        if (lineNum !== null) {
          const jumpBtn = document.createElement('button');
          jumpBtn.type = 'button';
          jumpBtn.className = 'smd-gview-btn';
          jumpBtn.textContent = 'Reveal in Editor (L' + (lineNum + 1) + ')';
          jumpBtn.addEventListener('click', () => requestRevealLine(lineNum));
          actions.appendChild(jumpBtn);
        }
        if (document.getElementById('smd-view-tab-preview') && (anchor || lineNum !== null)) {
          const prevBtn = document.createElement('button');
          prevBtn.type = 'button';
          prevBtn.className = 'smd-gview-btn';
          prevBtn.textContent = 'Show in Preview';
          prevBtn.addEventListener('click', () => {
            selectPreviewViewTab('preview', false);
            const targetEl = anchor ? document.getElementById(anchor) : null;
            if (targetEl) targetEl.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
            else if (lineNum !== null) scrollToLine(lineNum);
          });
          actions.appendChild(prevBtn);
        }
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'smd-gview-btn';
        clearBtn.textContent = 'Clear';
        clearBtn.addEventListener('click', () => {
          ui.graph.selected = '';
          refreshGraph();
          saveState();
        });
        actions.appendChild(clearBtn);
        frag.appendChild(actions);

        const outgoing = visibleEdgeList.filter((e) => e.getAttribute('data-edge-from') === key);
        const incoming = visibleEdgeList.filter((e) => e.getAttribute('data-edge-to') === key);

        function appendHopGroup(heading, list, dir) {
          const sub = document.createElement('div');
          sub.className = 'smd-gview-insp-sub';
          sub.textContent = heading + ' (' + list.length + ')';
          frag.appendChild(sub);
          if (!list.length) {
            const none = document.createElement('p');
            none.className = 'smd-gview-inspector-hint';
            none.textContent = 'None in active filters.';
            frag.appendChild(none);
            return;
          }
          const ul = document.createElement('ul');
          ul.className = 'smd-gview-hop-list';
          list.forEach((edgeEl) => {
            const peerKey = edgeEl.getAttribute(dir === 'out' ? 'data-edge-to' : 'data-edge-from') || '';
            const peer = nodeMap.get(peerKey);
            const peerId = peer && peer.getAttribute('data-node-display-id');
            const peerTitle = (peer && peer.getAttribute('data-node-title')) || peerKey;
            const eType = edgeEl.getAttribute('data-edge-type') || '';
            const eWeight = edgeEl.getAttribute('data-edge-weight') || '';
            const li = document.createElement('li');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'smd-gview-hop-btn';
            const metaSpan = document.createElement('span');
            metaSpan.className = 'smd-gview-hop-edge';
            metaSpan.textContent = (dir === 'out' ? '→ ' : '← ') + eType + ' · w=' + eWeight;
            const nameSpan = document.createElement('span');
            nameSpan.textContent = (peerId ? '#' + peerId + ' ' : '') + peerTitle;
            btn.append(metaSpan, nameSpan);
            btn.addEventListener('click', () => {
              ui.graph.selected = peerKey;
              refreshGraph();
              saveState();
              if (peer && canvas && peer.scrollIntoView) {
                peer.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest', inline: 'nearest' });
              }
            });
            li.appendChild(btn);
            ul.appendChild(li);
          });
          frag.appendChild(ul);
        }

        appendHopGroup('Outgoing edges', outgoing, 'out');
        appendHopGroup('Incoming edges', incoming, 'in');
        inspector.replaceChildren(frag);
      }

      function refreshGraph() {
        const visibleNodeKeys = new Set();
        nodes.forEach((n) => {
          const ok = nodeMatchesScope(n);
          if (ok) {
            n.removeAttribute('data-gview-hidden');
            visibleNodeKeys.add(n.getAttribute('data-node-key') || '');
          } else {
            n.setAttribute('data-gview-hidden', 'scope');
          }
        });

        const visibleEdges = [];
        edges.forEach((e) => {
          const fam = e.getAttribute('data-edge-family') || 'hierarchy';
          const from = e.getAttribute('data-edge-from') || '';
          const to = e.getAttribute('data-edge-to') || '';
          const ok = Boolean(ui.graph.families[fam]) && visibleNodeKeys.has(from) && visibleNodeKeys.has(to);
          if (ok) {
            e.removeAttribute('data-gview-hidden');
            visibleEdges.push(e);
          } else {
            e.setAttribute('data-gview-hidden', 'filter');
          }
        });
        if (visibleEdgesEl) visibleEdgesEl.textContent = String(visibleEdges.length);

        gview.querySelectorAll('[data-gview-family]').forEach((btn) => {
          const fam = btn.getAttribute('data-gview-family') || '';
          btn.setAttribute('aria-pressed', String(Boolean(ui.graph.families[fam])));
        });
        gview.querySelectorAll('[data-gview-scope]').forEach((btn) => {
          const sc = btn.getAttribute('data-gview-scope') || 'all';
          btn.setAttribute('aria-pressed', String((ui.graph.scope || 'all') === sc));
        });

        const selectedKey = ui.graph.selected && visibleNodeKeys.has(ui.graph.selected) ? ui.graph.selected : '';
        const query = String(ui.graph.search || '').trim().toLowerCase();
        const highlightNodes = new Set();
        const highlightEdges = new Set();
        const filteringActive = Boolean(selectedKey || query);

        if (selectedKey) {
          highlightNodes.add(selectedKey);
          visibleEdges.forEach((e) => {
            const from = e.getAttribute('data-edge-from') || '';
            const to = e.getAttribute('data-edge-to') || '';
            if (from === selectedKey || to === selectedKey) {
              highlightEdges.add(e);
              highlightNodes.add(from);
              highlightNodes.add(to);
            }
          });
        }

        if (query) {
          const matchedKeys = new Set();
          nodes.forEach((n) => {
            const key = n.getAttribute('data-node-key') || '';
            if (!visibleNodeKeys.has(key)) return;
            const hay = n.getAttribute('data-node-search') || '';
            if (hay.includes(query)) {
              matchedKeys.add(key);
              highlightNodes.add(key);
            }
          });
          visibleEdges.forEach((e) => {
            const from = e.getAttribute('data-edge-from') || '';
            const to = e.getAttribute('data-edge-to') || '';
            if (matchedKeys.has(from) || matchedKeys.has(to)) {
              highlightEdges.add(e);
              highlightNodes.add(from);
              highlightNodes.add(to);
            }
          });
        }

        nodes.forEach((n) => {
          const key = n.getAttribute('data-node-key') || '';
          if (key && key === selectedKey) n.setAttribute('data-selected', 'true');
          else n.removeAttribute('data-selected');
          if (!filteringActive) {
            n.removeAttribute('data-highlighted');
            n.removeAttribute('data-dimmed');
          } else if (highlightNodes.has(key)) {
            n.setAttribute('data-highlighted', 'true');
            n.removeAttribute('data-dimmed');
          } else {
            n.removeAttribute('data-highlighted');
            n.setAttribute('data-dimmed', 'true');
          }
        });

        visibleEdges.forEach((e) => {
          if (!filteringActive) {
            e.removeAttribute('data-highlighted');
            e.removeAttribute('data-dimmed');
          } else if (highlightEdges.has(e)) {
            e.setAttribute('data-highlighted', 'true');
            e.removeAttribute('data-dimmed');
          } else {
            e.removeAttribute('data-highlighted');
            e.setAttribute('data-dimmed', 'true');
          }
        });

        renderInspector(selectedKey ? nodeMap.get(selectedKey) : null, visibleEdges);
        applyZoom();
      }

      if (searchInput && ui.graph.search) searchInput.value = ui.graph.search;

      gview.querySelectorAll('[data-gview-family]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const fam = btn.getAttribute('data-gview-family') || '';
          ui.graph.families[fam] = !ui.graph.families[fam];
          refreshGraph();
          saveState();
        });
      });

      gview.querySelectorAll('[data-gview-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
          ui.graph.scope = btn.getAttribute('data-gview-scope') || 'all';
          refreshGraph();
          saveState();
        });
      });

      if (searchInput) {
        searchInput.addEventListener('input', () => {
          ui.graph.search = searchInput.value || '';
          refreshGraph();
          saveState();
        });
      }

      gview.querySelectorAll('[data-gview-zoom]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const act = btn.getAttribute('data-gview-zoom');
          if (act === 'in') ui.graph.zoom = Math.min(200, (Number(ui.graph.zoom) || 100) + 20);
          else if (act === 'out') ui.graph.zoom = Math.max(50, (Number(ui.graph.zoom) || 100) - 20);
          else ui.graph.zoom = 100;
          applyZoom();
          saveState();
        });
      });

      nodes.forEach((n) => {
        const key = n.getAttribute('data-node-key') || '';
        const rawLine = n.getAttribute('data-node-line');
        const lineNum = rawLine !== null && rawLine !== '' ? Number(rawLine) : null;
        n.addEventListener('click', (e) => {
          e.stopPropagation();
          ui.graph.selected = ui.graph.selected === key ? '' : key;
          refreshGraph();
          saveState();
        });
        n.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          if (lineNum !== null) requestRevealLine(lineNum);
        });
        n.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            ui.graph.selected = ui.graph.selected === key ? '' : key;
            refreshGraph();
            saveState();
          }
        });
      });

      if (canvas) {
        canvas.addEventListener('click', (e) => {
          if (e.target === canvas || e.target === svg) {
            if (ui.graph.selected) {
              ui.graph.selected = '';
              refreshGraph();
              saveState();
            }
          }
        });
        canvas.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && ui.graph.selected) {
            ui.graph.selected = '';
            refreshGraph();
            saveState();
          }
        });
      }

      refreshGraph();
    });
  }

  /** Interactive Semantic Data-Flow & Enterprise Architecture Explorer (```flow) */
  const FLOW_PALETTE = ['blue', 'teal', 'indigo', 'amber', 'purple', 'green', 'cyan', 'orange', 'pink', 'red'];
  const FLOW_PII_GATES = new Set(['mask-pii', 'tokenize', 'encrypt', 'anonymize']);
  const FLOW_ORIGIN_KINDS = new Set(['actor', 'client', 'mobile', 'iot']);

  function flowRoundedPolyline(pts, radius) {
    const rad = radius || 10;
    if (!pts.length) return '';
    if (pts.length === 1) return 'M ' + pts[0][0] + ' ' + pts[0][1];
    const parts = ['M ' + Math.round(pts[0][0]) + ' ' + Math.round(pts[0][1])];
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = pts[i - 1], curr = pts[i], next = pts[i + 1];
      const dx1 = curr[0] - prev[0], dy1 = curr[1] - prev[1];
      const len1 = Math.hypot(dx1, dy1);
      const dx2 = next[0] - curr[0], dy2 = next[1] - curr[1];
      const len2 = Math.hypot(dx2, dy2);
      if (len1 < 2 || len2 < 2) {
        parts.push('L ' + Math.round(curr[0]) + ' ' + Math.round(curr[1]));
        continue;
      }
      const r = Math.min(rad, len1 * 0.45, len2 * 0.45);
      const p1x = curr[0] - (dx1 / len1) * r, p1y = curr[1] - (dy1 / len1) * r;
      const p2x = curr[0] + (dx2 / len2) * r, p2y = curr[1] + (dy2 / len2) * r;
      parts.push(
        'L ' + (Math.round(p1x * 10) / 10) + ' ' + (Math.round(p1y * 10) / 10),
        'Q ' + Math.round(curr[0]) + ' ' + Math.round(curr[1]) + ', ' + (Math.round(p2x * 10) / 10) + ' ' + (Math.round(p2y * 10) / 10)
      );
    }
    const last = pts[pts.length - 1];
    parts.push('L ' + Math.round(last[0]) + ' ' + Math.round(last[1]));
    return parts.join(' ');
  }

  function flowRectsOverlap(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  }

  function flowOpenHorizontalCorridor(obstacles, targetY, globalMinY, globalMaxY, nextTop, nextBot) {
    const sorted = obstacles.slice().sort((a, b) => a.y - b.y);
    const intervals = [];
    sorted.forEach((b) => {
      const top = b.y - 8, bot = b.y + b.height + 8;
      const last = intervals.length ? intervals[intervals.length - 1] : null;
      if (last && top <= last[1]) last[1] = Math.max(last[1], bot);
      else intervals.push([top, bot]);
    });
    let bestGapY = null, bestDist = Infinity;
    for (let i = 0; i + 1 < intervals.length; i++) {
      const gapStart = intervals[i][1], gapEnd = intervals[i + 1][0];
      if (gapEnd - gapStart >= 18) {
        const mid = Math.round((gapStart + gapEnd) / 2);
        const dist = Math.abs(mid - targetY);
        if (dist < bestDist) { bestDist = dist; bestGapY = mid; }
      }
    }
    if (bestGapY !== null) return bestGapY;
    return targetY <= (globalMinY + globalMaxY) / 2
      ? globalMinY - 24 - nextTop() * 20
      : globalMaxY + 24 + nextBot() * 20;
  }

  function truncFlow(s, n) {
    const str = String(s || '');
    return str.length <= n ? str : str.slice(0, Math.max(1, n - 1)) + '…';
  }

  function flowEffectiveRootDepth(data) {
    if ((data.maxDepth || 1) <= 1) return 1;
    if (data.explicitZoom === null || data.explicitZoom === undefined) return data.initialZoomDepth || 1;
    const hasSub = (data.nodes || []).some((n) => n.depth === data.explicitZoom && n.subresource);
    if (hasSub && data.explicitZoom > 1) return data.explicitZoom - 1;
    return Math.min(Math.max(1, data.explicitZoom), data.maxDepth);
  }

  function flowActiveInPhase(lifecycle, itemPhase, phases, selectedPhase) {
    if (!selectedPhase || selectedPhase === 'all') return true;
    if (!phases || !phases.length) {
      if (selectedPhase === 'as-is' && lifecycle === 'planned') return false;
      if (selectedPhase === 'target' && lifecycle === 'deprecated') return false;
      return true;
    }
    const idx = phases.findIndex((p) => p.id === selectedPhase);
    if (idx < 0) return true;
    const isFirst = idx === 0;
    const isLast = idx === phases.length - 1 && phases.length > 1;
    if (itemPhase) {
      const pIdx = phases.findIndex((p) => p.id === itemPhase);
      if (pIdx >= 0 && pIdx > idx) return false;
    } else if (lifecycle === 'planned' && isFirst) return false;
    if (lifecycle === 'deprecated' && isLast) return false;
    return true;
  }

  function flowProjectScope(data, scopeNodeId, phaseFilter) {
    const nodeById = new Map((data.nodes || []).map((n) => [n.id, n]));
    const scopeNode = scopeNodeId ? nodeById.get(scopeNodeId) : null;
    const activeScopeId = scopeNode ? scopeNode.id : null;
    const breadcrumbs = [{ id: null, label: 'L1 Overview' }];
    if (scopeNode) {
      for (let d = 1; d <= scopeNode.path.length; d++) {
        const ancId = scopeNode.path.slice(0, d).join('.');
        const anc = nodeById.get(ancId);
        breadcrumbs.push({ id: ancId, label: (anc && anc.label) || scopeNode.path[d - 1] });
      }
    }
    const visibleDepth = scopeNode ? scopeNode.depth + 1 : flowEffectiveRootDepth(data);
    const activeIds = new Set();
    (data.nodes || []).forEach((n) => {
      if (flowActiveInPhase(n.lifecycle, n.phase, data.phases, phaseFilter)) activeIds.add(n.id);
    });
    const descCount = (id) => {
      const n = nodeById.get(id);
      if (!n) return 0;
      let total = 0;
      (n.childIds || []).forEach((cid) => {
        if (activeIds.has(cid)) total += 1 + descCount(cid);
      });
      return total;
    };
    const primary = new Map();
    if (!scopeNode) {
      (data.nodes || []).forEach((n) => {
        if (!activeIds.has(n.id)) return;
        const activeKids = (n.childIds || []).filter((c) => activeIds.has(c));
        if (n.depth === visibleDepth || (n.depth < visibleDepth && activeKids.length === 0)) primary.set(n.id, n);
      });
    } else {
      (scopeNode.childIds || []).forEach((cid) => {
        const c = nodeById.get(cid);
        if (c && activeIds.has(c.id)) primary.set(c.id, c);
      });
    }
    const mapEnd = (rawId) => {
      if (!activeIds.has(rawId)) return null;
      if (primary.has(rawId)) return { id: rawId };
      const parts = rawId.split('.');
      for (let d = parts.length - 1; d >= 1; d--) {
        const anc = parts.slice(0, d).join('.');
        if (primary.has(anc)) return { id: anc };
      }
      if (!scopeNode || rawId === scopeNode.id) return null;
      let common = 0;
      while (common < scopeNode.path.length && common < parts.length && scopeNode.path[common] === parts[common]) common++;
      const extId = parts.slice(0, Math.max(1, Math.min(parts.length, common + 1))).join('.');
      const extNode = nodeById.get(extId) || nodeById.get(rawId);
      if (!extNode || !activeIds.has(extNode.id)) return null;
      return { id: extNode.id, external: extNode };
    };
    const ingress = new Map();
    const egress = new Map();
    const buckets = new Map();
    (data.edges || []).forEach((e) => {
      if (!flowActiveInPhase(e.lifecycle, e.phase, data.phases, phaseFilter)) return;
      const mf = mapEnd(e.from);
      const mt = mapEnd(e.to);
      if (!mf || !mt || (mf.external && mt.external)) return;
      if (mf.id === mt.id && !mf.external && !mt.external) return;
      let fId = mf.id;
      let tId = mt.id;
      if (mf.external) { fId = '__in__:' + mf.external.id; ingress.set(fId, mf.external); }
      if (mt.external) { tId = '__out__:' + mt.external.id; egress.set(tId, mt.external); }
      const k = fId + '\0' + tId;
      if (!buckets.has(k)) buckets.set(k, { from: fId, to: tId, edges: [] });
      buckets.get(k).edges.push(e);
    });
    const nodes = [];
    ingress.forEach((ext, sid) => nodes.push({
      id: sid, label: ext.label, kind: ext.kind, tech: ext.tech, lenses: ext.lenses || {},
      childCount: 0, zoomable: false, stub: 'ingress', stubJumpScope: ext.parentId, sourceNode: ext,
    }));
    primary.forEach((n) => {
      const kids = (n.childIds || []).filter((c) => activeIds.has(c)).length;
      nodes.push({
        id: n.id, label: n.label, kind: n.kind, tech: n.tech, stage: n.stage, lenses: n.lenses || {},
        childCount: kids > 0 ? kids : descCount(n.id), zoomable: kids > 0, drill: n.drill, sourceNode: n,
      });
    });
    egress.forEach((ext, sid) => nodes.push({
      id: sid, label: ext.label, kind: ext.kind, tech: ext.tech, lenses: ext.lenses || {},
      childCount: 0, zoomable: false, stub: 'egress', stubJumpScope: ext.parentId, sourceNode: ext,
    }));
    const prio = ['sync', 'stream', 'async', 'batch', 'control'];
    const edges = [];
    let ei = 0;
    buckets.forEach((b) => {
      ei++;
      const sorted = b.edges.slice().sort((x, y) => prio.indexOf(x.mode) - prio.indexOf(y.mode));
      const p = sorted[0];
      const lbl = b.edges.length === 1 ? p.label : (p.label ? p.label + ' (+' + (b.edges.length - 1) + ')' : b.edges.length + ' flows');
      edges.push({
        id: 'pe' + ei, from: b.from, to: b.to, op: p.op, label: lbl, mode: p.mode || 'sync',
        dotted: b.edges.every((x) => x.dotted), bidirectional: b.edges.some((x) => x.bidirectional),
        rolledUpCount: b.edges.length, sourceEdges: b.edges, primaryEdge: p,
      });
    });
    return { scopeNodeId: activeScopeId, scopeNode, breadcrumbs, visibleDepth, nodes, edges };
  }

  function flowLayoutScope(data, proj, activeLens) {
    const dir = data.direction === 'tb' ? 'tb' : 'lr';
    const isZoomed = proj.scopeNodeId !== null;
    const nodeW = 196, nodeH = 68, stubW = 152, stubH = 52, gapX = 152, gapY = 52, padX = 36;
    const padTop = (data.stages && data.stages.length > 0) || isZoomed ? 58 : 38;
    const padBottom = 40;
    if (!proj.nodes.length) return { width: 420, height: 120, direction: dir, activeLens, lanes: [], boundaries: [], nodes: [], edges: [] };

    const stageRank = new Map((data.stages || []).map((s, idx) => [s.id, idx]));
    const primaryNodes = proj.nodes.filter((n) => !n.stub);
    const ingressNodes = proj.nodes.filter((n) => n.stub === 'ingress');
    const egressNodes = proj.nodes.filter((n) => n.stub === 'egress');
    const declIdx = new Map(proj.nodes.map((n, i) => [n.id, i]));

    // 1. Cycle-safe Eades-Lin-Smyth greedy cycle breaking + longest-path ranking
    const rawCol = new Map();
    const pSet = new Set(primaryNodes.map((n) => n.id));
    const nodeMap = new Map(primaryNodes.map((n) => [n.id, n]));
    const primaryEdges = [], secondaryEdges = [];
    proj.edges.forEach((e) => {
      if (!pSet.has(e.from) || !pSet.has(e.to) || e.from === e.to) return;
      if (e.primaryEdge.fallback || e.dotted || e.mode === 'control') secondaryEdges.push(e);
      else primaryEdges.push(e);
    });
    const outSet = new Map(primaryNodes.map((n) => [n.id, new Set()]));
    const inSet = new Map(primaryNodes.map((n) => [n.id, new Set()]));
    const remaining = new Set(primaryNodes.map((n) => n.id));
    primaryEdges.forEach((e) => { outSet.get(e.from).add(e.to); inSet.get(e.to).add(e.from); });
    const leftOrder = [], rightOrder = [];
    const removeV = (id) => {
      remaining.delete(id);
      (outSet.get(id) || []).forEach((v) => { if (inSet.has(v)) inSet.get(v).delete(id); });
      (inSet.get(id) || []).forEach((u) => { if (outSet.has(u)) outSet.get(u).delete(id); });
    };
    while (remaining.size > 0) {
      let changed = true;
      while (changed && remaining.size > 0) {
        changed = false;
        Array.from(remaining).forEach((id) => {
          if (outSet.get(id).size === 0 && inSet.get(id).size > 0) { rightOrder.push(id); removeV(id); changed = true; }
        });
        Array.from(remaining).forEach((id) => {
          if (inSet.get(id).size === 0) { leftOrder.push(id); removeV(id); changed = true; }
        });
      }
      if (!remaining.size) break;
      let bestId = null, bestScore = -Infinity;
      remaining.forEach((id) => {
        const n = nodeMap.get(id);
        const originBonus = FLOW_ORIGIN_KINDS.has(n.kind) ? 100 : 0;
        const stageBonus = !isZoomed && n.stage && stageRank.has(n.stage) ? (50 - stageRank.get(n.stage) * 5) : 0;
        const score = (outSet.get(id).size - inSet.get(id).size) * 10 + originBonus + stageBonus - (declIdx.get(id) || 0) * 0.01;
        if (score > bestScore) { bestScore = score; bestId = id; }
      });
      if (bestId) { leftOrder.push(bestId); removeV(bestId); }
    }
    const linearOrder = leftOrder.concat(rightOrder.slice().reverse());
    const orderPos = new Map(linearOrder.map((id, idx) => [id, idx]));
    const dagOut = new Map(primaryNodes.map((n) => [n.id, []]));
    const addDagEdge = (u, v) => {
      if ((orderPos.get(u) || 0) >= (orderPos.get(v) || 0)) return;
      const list = dagOut.get(u);
      if (list.indexOf(v) < 0) list.push(v);
    };
    primaryEdges.forEach((e) => addDagEdge(e.from, e.to));
    secondaryEdges.forEach((e) => addDagEdge(e.from, e.to));
    const isPinned = (id) => {
      if (isZoomed) return false;
      const n = nodeMap.get(id);
      return Boolean(n && n.stage && stageRank.has(n.stage));
    };
    primaryNodes.forEach((n) => { if (isPinned(n.id)) rawCol.set(n.id, stageRank.get(n.stage)); });
    linearOrder.forEach((u) => {
      if (!rawCol.has(u)) rawCol.set(u, 0);
      const cu = rawCol.get(u) || 0;
      (dagOut.get(u) || []).forEach((v) => {
        if (!isPinned(v)) rawCol.set(v, Math.max(rawCol.get(v) || 0, cu + 1));
      });
    });

    const distCols = Array.from(new Set(primaryNodes.map((n) => rawCol.get(n.id) || 0))).sort((a, b) => a - b);
    const colShift = ingressNodes.length > 0 ? 1 : 0;
    const colMap = new Map(distCols.map((c, idx) => [c, idx + colShift]));
    const nodeCol = new Map();
    ingressNodes.forEach((n) => nodeCol.set(n.id, 0));
    primaryNodes.forEach((n) => nodeCol.set(n.id, colMap.get(rawCol.get(n.id) || 0)));
    const egressCol = colShift + Math.max(1, distCols.length);
    egressNodes.forEach((n) => nodeCol.set(n.id, egressCol));
    const totalCols = egressNodes.length > 0 ? egressCol + 1 : colShift + Math.max(1, distCols.length);

    const columns = Array.from({ length: totalCols }, () => []);
    proj.nodes.forEach((n) => columns[nodeCol.get(n.id) || 0].push(n));

    // 2. Boundary-contiguous 3-pass barycenter row ordering
    const lensOrder = new Map();
    (data.boundaries || []).filter((b) => b.lens === activeLens).forEach((b, i) => lensOrder.set(b.id, i));
    const rowOf = new Map();
    columns.forEach((colList) => {
      colList.sort((a, b) => {
        const la = (a.lenses && a.lenses[activeLens]) || '';
        const lb = (b.lenses && b.lenses[activeLens]) || '';
        if (la !== lb && activeLens !== 'none') {
          const oa = lensOrder.has(la) ? lensOrder.get(la) : 999;
          const ob = lensOrder.has(lb) ? lensOrder.get(lb) : 999;
          if (oa !== ob) return oa - ob;
          return la.localeCompare(lb);
        }
        return (declIdx.get(a.id) || 0) - (declIdx.get(b.id) || 0);
      });
      colList.forEach((n, idx) => rowOf.set(n.id, idx));
    });

    const neighRows = (id, delta) => {
      const mc = nodeCol.get(id) || 0;
      const out = [];
      proj.edges.forEach((e) => {
        const o = e.from === id ? e.to : (e.to === id ? e.from : null);
        if (!o) return;
        const oc = nodeCol.get(o) || 0;
        if ((delta < 0 && oc < mc) || (delta > 0 && oc > mc)) {
          if (rowOf.has(o)) out.push(rowOf.get(o));
        }
      });
      return out;
    };
    const sortClustered = (list, delta) => {
      if (list.length <= 1) return;
      const bary = new Map(), hasN = new Map();
      list.forEach((n) => {
        const r = neighRows(n.id, delta);
        if (r.length) { bary.set(n.id, r.reduce((a, b) => a + b, 0) / r.length); hasN.set(n.id, true); }
        else { bary.set(n.id, rowOf.get(n.id) || 0); hasN.set(n.id, false); }
      });
      if (!activeLens || activeLens === 'none') {
        list.sort((a, b) => {
          const diff = (bary.get(a.id) || 0) - (bary.get(b.id) || 0);
          return Math.abs(diff) > 0.05 ? diff : (declIdx.get(a.id) || 0) - (declIdx.get(b.id) || 0);
        });
        return;
      }
      const gSum = new Map();
      list.forEach((n) => {
        const g = (n.lenses && n.lenses[activeLens]) || ('__solo_' + n.id);
        const ent = gSum.get(g) || { sum: 0, count: 0, fb: rowOf.get(n.id) || 0 };
        if (hasN.get(n.id)) { ent.sum += bary.get(n.id) || 0; ent.count += 1; }
        ent.fb = Math.min(ent.fb, rowOf.get(n.id) || 0);
        gSum.set(g, ent);
      });
      const gScore = (g) => { const e = gSum.get(g); return !e ? 0 : (e.count > 0 ? e.sum / e.count : e.fb); };
      list.sort((a, b) => {
        const ga = (a.lenses && a.lenses[activeLens]) || ('__solo_' + a.id);
        const gb = (b.lenses && b.lenses[activeLens]) || ('__solo_' + b.id);
        if (ga !== gb) {
          const diff = gScore(ga) - gScore(gb);
          if (Math.abs(diff) > 0.08) return diff;
          const oa = lensOrder.has((a.lenses && a.lenses[activeLens]) || '') ? lensOrder.get(a.lenses[activeLens]) : 999;
          const ob = lensOrder.has((b.lenses && b.lenses[activeLens]) || '') ? lensOrder.get(b.lenses[activeLens]) : 999;
          if (oa !== ob) return oa - ob;
        }
        const nd = (bary.get(a.id) || 0) - (bary.get(b.id) || 0);
        return Math.abs(nd) > 0.05 ? nd : (declIdx.get(a.id) || 0) - (declIdx.get(b.id) || 0);
      });
    };
    for (let pass = 0; pass < 3; pass++) {
      for (let c = 1; c < totalCols; c++) { sortClustered(columns[c], -1); columns[c].forEach((n, idx) => rowOf.set(n.id, idx)); }
      for (let c = totalCols - 2; c >= 0; c--) { sortClustered(columns[c], 1); columns[c].forEach((n, idx) => rowOf.set(n.id, idx)); }
    }

    // 3. Initial pixel placement
    const colWidths = columns.map((list) => (list.length > 0 && list.every((n) => Boolean(n.stub)) ? stubW : nodeW));
    const colX = [];
    let cx = padX;
    for (let c = 0; c < totalCols; c++) { colX.push(cx); cx += colWidths[c] + (c < totalCols - 1 ? gapX : 0); }
    const maxRows = Math.max(1, ...columns.map((l) => l.length));
    const contentH = maxRows * nodeH + Math.max(0, maxRows - 1) * gapY;
    const rawNodes = [];
    const boxById = new Map();
    for (let c = 0; c < totalCols; c++) {
      const list = columns[c];
      if (!list.length) continue;
      const isStub = list.every((n) => Boolean(n.stub));
      const ih = isStub ? stubH : nodeH;
      const stackH = list.length * ih + Math.max(0, list.length - 1) * gapY;
      const sy = padTop + (isZoomed ? 16 : 0) + Math.round((contentH - stackH) / 2);
      list.forEach((n, r) => {
        const w = n.stub ? stubW : nodeW;
        const h = n.stub ? stubH : nodeH;
        const box = dir === 'lr'
          ? { id: n.id, node: n, col: c, row: r, x: colX[c] + Math.round((colWidths[c] - w) / 2), y: sy + r * (ih + gapY), width: w, height: h }
          : { id: n.id, node: n, col: c, row: r, x: padX + r * (nodeW + 38), y: padTop + c * (nodeH + 76), width: w, height: h };
        rawNodes.push(box);
        boxById.set(n.id, box);
      });
    }

    const rawLanes = [];
    if (dir === 'lr') {
      if (isZoomed) {
        if (ingressNodes.length) rawLanes.push({ label: 'External Callers', x: colX[0], y: 20, width: colWidths[0] });
        if (egressNodes.length) rawLanes.push({ label: 'External Consumers', x: colX[egressCol], y: 20, width: colWidths[egressCol] });
      } else if (data.stages && data.stages.length) {
        const byRank = new Map(data.stages.map((s, idx) => [idx, s]));
        distCols.forEach((rc, idx) => {
          const st = byRank.get(rc);
          const ci = idx + colShift;
          if (st) rawLanes.push({ label: st.label, x: colX[ci], y: 20, width: colWidths[ci] });
        });
      }
    }

    // 4. Clean non-overlapping boundary enclosures
    const rawBoundaries = [];
    if (activeLens && activeLens !== 'none') {
      const expMap = new Map();
      (data.boundaries || []).filter((b) => b.lens === activeLens).forEach((b) => expMap.set(b.id, b));
      const stageLabelMap = activeLens === 'stage'
        ? new Map((data.stages || []).map((s) => [s.id, s.label]))
        : null;
      const members = new Map();
      primaryNodes.forEach((n) => {
        const val = n.lenses && n.lenses[activeLens];
        const bx = val && boxById.get(n.id);
        if (!bx) return;
        if (!members.has(val)) members.set(val, []);
        members.get(val).push(bx);
      });
      const allP = primaryNodes.map((n) => boxById.get(n.id)).filter(Boolean);
      const keys = [...Array.from(expMap.keys()).filter((k) => members.has(k)), ...Array.from(members.keys()).filter((k) => !expMap.has(k))];
      keys.forEach((gid, idx) => {
        const mems = members.get(gid);
        const decl = expMap.get(gid);
        const resolvedLabel = (decl && decl.label) || (stageLabelMap && stageLabelMap.get(gid)) || gid;
        const color = (decl && decl.color) || FLOW_PALETTE[idx % FLOW_PALETTE.length];
        const memSet = new Set(mems.map((m) => m.id));
        const foreign = allP.filter((b) => !memSet.has(b.id));
        const hasForeign = (grp) => {
          const x0 = Math.min(...grp.map((b) => b.x)) - 4, x1 = Math.max(...grp.map((b) => b.x + b.width)) + 4;
          const y0 = Math.min(...grp.map((b) => b.y)) - 4, y1 = Math.max(...grp.map((b) => b.y + b.height)) + 4;
          return foreign.some((f) => f.x < x1 && f.x + f.width > x0 && f.y < y1 && f.y + f.height > y0);
        };
        let clusters = [mems.slice()];
        if (mems.length > 1 && hasForeign(mems)) {
          clusters = [];
          mems.slice().sort((a, b) => a.col - b.col || a.row - b.row).forEach((bx) => {
            const hit = clusters.find((cl) => !hasForeign([...cl, bx]));
            if (hit) hit.push(bx); else clusters.push([bx]);
          });
        }
        const subBoxes = clusters.map((cl) => {
          const x0 = Math.min(...cl.map((b) => b.x)) - 11, y0 = Math.min(...cl.map((b) => b.y)) - 22;
          const x1 = Math.max(...cl.map((b) => b.x + b.width)) + 11, y1 = Math.max(...cl.map((b) => b.y + b.height)) + 11;
          return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        });
        rawBoundaries.push({
          boundaryId: gid, lens: activeLens, label: resolvedLabel,
          trust: decl && decl.trust, cidr: decl && decl.cidr, region: decl && decl.region,
          egressCost: decl && decl.egressCost, color, memberIds: mems.map((m) => m.id),
          subBoxes, bridges: [], boundary: decl,
        });
      });
    }

    let rawScopeFrame = null;
    if (isZoomed && proj.scopeNode && primaryNodes.length) {
      const pbs = primaryNodes.map((n) => boxById.get(n.id)).filter(Boolean);
      const innerRects = pbs.concat(rawBoundaries.flatMap((b) => b.subBoxes));
      const hasInnerBounds = rawBoundaries.some((b) => b.subBoxes.length > 0);
      const framePadX = hasInnerBounds ? 16 : 18;
      const framePadTop = 28;
      const framePadBottom = hasInnerBounds ? 14 : 16;
      const minX = Math.min(...innerRects.map((b) => b.x)) - framePadX;
      const minY = Math.min(...innerRects.map((b) => b.y)) - framePadTop;
      const maxX = Math.max(...innerRects.map((b) => b.x + b.width)) + framePadX;
      const maxY = Math.max(...innerRects.map((b) => b.y + b.height)) + framePadBottom;
      rawScopeFrame = { label: proj.scopeNode.label + ' (' + proj.scopeNode.id + '.*)', x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }

    // 5. Obstacle-avoiding rounded-channel edge router + 2D pill de-overlapping
    const outBy = new Map(), inBy = new Map();
    proj.edges.forEach((e) => {
      const a = boxById.get(e.from), b = boxById.get(e.to);
      if (!a || !b) return;
      if (dir === 'tb' || b.col > a.col) {
        if (!outBy.has(e.from)) outBy.set(e.from, []);
        outBy.get(e.from).push(e);
        if (!inBy.has(e.to)) inBy.set(e.to, []);
        inBy.get(e.to).push(e);
      }
    });
    outBy.forEach((list, id) => {
      const src = boxById.get(id);
      list.sort((a, b) => {
        const ba = boxById.get(a.to), bb = boxById.get(b.to);
        return dir === 'lr' ? (ba.y - src.y) - (bb.y - src.y) : (ba.x - src.x) - (bb.x - src.x);
      });
    });
    inBy.forEach((list, id) => {
      const dst = boxById.get(id);
      list.sort((a, b) => {
        const ba = boxById.get(a.from), bb = boxById.get(b.from);
        return dir === 'lr' ? (ba.y - dst.y) - (bb.y - dst.y) : (ba.x - dst.x) - (bb.x - dst.x);
      });
    });
    const pOff = (list, eid, span) => {
      if (!list || list.length <= 1) return 0;
      const idx = list.findIndex((x) => x.id === eid);
      return idx < 0 ? 0 : Math.round((idx - (list.length - 1) / 2) * Math.min(12, span / list.length));
    };

    const nodesByCol = new Map();
    rawNodes.forEach((nb) => {
      if (!nodesByCol.has(nb.col)) nodesByCol.set(nb.col, []);
      nodesByCol.get(nb.col).push(nb);
    });
    nodesByCol.forEach((list) => list.sort((a, b) => a.y - b.y));

    const pairCount = new Map();
    let topTrack = 0, botTrack = 0;
    const colRightT = new Map(), colLeftT = new Map();
    const nextRT = (c) => { const t = colRightT.get(c) || 0; colRightT.set(c, t + 1); return t; };
    const nextLT = (c) => { const t = colLeftT.get(c) || 0; colLeftT.set(c, t + 1); return t; };

    let globalMinY = Math.min(...rawNodes.map((n) => n.y));
    let globalMaxY = Math.max(...rawNodes.map((n) => n.y + n.height));
    if (rawScopeFrame) {
      if (rawScopeFrame.y < globalMinY) globalMinY = rawScopeFrame.y;
      if (rawScopeFrame.y + rawScopeFrame.height > globalMaxY) globalMaxY = rawScopeFrame.y + rawScopeFrame.height;
    }
    rawBoundaries.forEach((b) => b.subBoxes.forEach((sb) => {
      if (sb.y < globalMinY) globalMinY = sb.y;
      if (sb.y + sb.height > globalMaxY) globalMaxY = sb.y + sb.height;
    }));
    const midCanvasY = (globalMinY + globalMaxY) / 2;

    const extraBounds = [];
    const draftEdges = [];
    proj.edges.forEach((e) => {
      const a = boxById.get(e.from), b = boxById.get(e.to);
      if (!a || !b) return;
      const uKey = a.id < b.id ? (a.id + '\0' + b.id) : (b.id + '\0' + a.id);
      const pIdx = pairCount.get(uKey) || 0;
      pairCount.set(uKey, pIdx + 1);

      if (dir === 'tb') {
        const o1 = pOff(outBy.get(e.from), e.id, a.width * 0.55);
        const o2 = pOff(inBy.get(e.to), e.id, b.width * 0.55);
        if (b.y > a.y) {
          const x1 = Math.round(a.x + a.width / 2 + o1), y1 = a.y + a.height, x2 = Math.round(b.x + b.width / 2 + o2), y2 = b.y;
          const dy = Math.max(24, Math.round((y2 - y1) * 0.5));
          draftEdges.push({ id: e.id, edge: e, pathD: `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`, labelX: Math.round((x1 + x2) / 2), labelY: Math.round((y1 + y2) / 2), arrowAngleDeg: 90, startX: x1, startY: y1, endX: x2, endY: y2, isBackEdge: false });
        } else {
          const tr = nextRT(Math.max(a.col, b.col));
          const maxR = Math.max(...rawNodes.map((n) => n.x + n.width));
          const chX = maxR + 28 + tr * 20;
          const y1 = Math.round(a.y + a.height / 2), y2 = Math.round(b.y + b.height / 2);
          const pathD = flowRoundedPolyline([[a.x + a.width, y1], [chX, y1], [chX, y2], [b.x + b.width, y2]], 12);
          extraBounds.push({ x: chX - 10, y: Math.min(y1, y2), width: 24, height: Math.abs(y2 - y1) });
          draftEdges.push({ id: e.id, edge: e, pathD, labelX: chX, labelY: Math.round((y1 + y2) / 2), arrowAngleDeg: 180, startX: a.x + a.width, startY: y1, endX: b.x + b.width, endY: y2, isBackEdge: true });
        }
        return;
      }

      if (b.col > a.col) {
        const o1 = pOff(outBy.get(e.from), e.id, a.height * 0.58);
        const o2 = pOff(inBy.get(e.to), e.id, b.height * 0.58);
        const x1 = a.x + a.width, y1 = Math.round(a.y + a.height / 2 + o1);
        const x2 = b.x, y2 = Math.round(b.y + b.height / 2 + o2);
        let blocked = false;
        if (b.col > a.col + 1) {
          const bMin = Math.min(y1, y2) - 10, bMax = Math.max(y1, y2) + 10;
          for (let c = a.col + 1; c < b.col && !blocked; c++) {
            const mids = nodesByCol.get(c) || [];
            for (let mi = 0; mi < mids.length; mi++) {
              if (mids[mi].y < bMax && mids[mi].y + mids[mi].height > bMin) { blocked = true; break; }
            }
          }
        }
        if (!blocked) {
          const dx = Math.max(32, Math.round((x2 - x1) * 0.46));
          draftEdges.push({ id: e.id, edge: e, pathD: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, labelX: Math.round((x1 + x2) / 2), labelY: Math.round((y1 + y2) / 2), arrowAngleDeg: 0, startX: x1, startY: y1, endX: x2, endY: y2, isBackEdge: false });
        } else {
          const midBoxes = [];
          for (let c = a.col + 1; c < b.col; c++) (nodesByCol.get(c) || []).forEach((mb) => midBoxes.push(mb));
          const corrY = flowOpenHorizontalCorridor(midBoxes, (y1 + y2) / 2, globalMinY, globalMaxY, () => topTrack++, () => botTrack++);
          const tX1 = x1 + 22 + nextRT(a.col) * 10;
          const tX2 = x2 - 22 - nextLT(b.col) * 10;
          const pathD = flowRoundedPolyline([[x1, y1], [tX1, y1], [tX1, corrY], [tX2, corrY], [tX2, y2], [x2, y2]], 11);
          extraBounds.push({ x: Math.min(x1, x2), y: corrY - 12, width: Math.abs(x2 - x1), height: 24 });
          draftEdges.push({ id: e.id, edge: e, pathD, labelX: Math.round((tX1 + tX2) / 2), labelY: corrY, arrowAngleDeg: 0, startX: x1, startY: y1, endX: x2, endY: y2, isBackEdge: false });
        }
      } else if (b.col === a.col) {
        const down = b.y >= a.y;
        if (Math.abs(b.row - a.row) <= 1) {
          const pShift = pIdx === 0 ? 0 : (down ? 16 : -16);
          const x1 = Math.round(a.x + a.width / 2 + pShift), y1 = down ? a.y + a.height : a.y;
          const x2 = Math.round(b.x + b.width / 2 + pShift), y2 = down ? b.y : b.y + b.height;
          const dy = Math.max(14, Math.round(Math.abs(y2 - y1) * 0.45));
          draftEdges.push({ id: e.id, edge: e, pathD: `M ${x1} ${y1} C ${x1} ${y1 + (down ? dy : -dy)}, ${x2} ${y2 - (down ? dy : -dy)}, ${x2} ${y2}`, labelX: x1 + (pIdx === 0 ? 0 : (down ? 26 : -26)), labelY: Math.round((y1 + y2) / 2), arrowAngleDeg: down ? 90 : -90, startX: x1, startY: y1, endX: x2, endY: y2, isBackEdge: !down });
        } else {
          const tr = nextRT(a.col);
          const chX = a.x + a.width + 22 + tr * 15;
          const y1 = Math.round(a.y + a.height / 2 + (down ? 10 : -10));
          const y2 = Math.round(b.y + b.height / 2 + (down ? -10 : 10));
          const pathD = flowRoundedPolyline([[a.x + a.width, y1], [chX, y1], [chX, y2], [b.x + b.width, y2]], 10);
          extraBounds.push({ x: a.x + a.width, y: Math.min(y1, y2), width: chX - (a.x + a.width) + 12, height: Math.abs(y2 - y1) });
          draftEdges.push({ id: e.id, edge: e, pathD, labelX: chX, labelY: Math.round((y1 + y2) / 2), arrowAngleDeg: 180, startX: a.x + a.width, startY: y1, endX: b.x + b.width, endY: y2, isBackEdge: !down });
        }
      } else {
        const colA = nodesByCol.get(a.col) || [a];
        const colB = nodesByCol.get(b.col) || [b];
        const aTop = colA[0].id === a.id, aBot = colA[colA.length - 1].id === a.id;
        const bTop = colB[0].id === b.id, bBot = colB[colB.length - 1].id === b.id;
        const avgY = (a.y + b.y + a.height) / 2;
        const useTop = (aTop && bTop) || (!bBot && bTop && avgY <= midCanvasY);
        const corrY = useTop ? globalMinY - 26 - (topTrack++) * 22 : globalMaxY + 26 + (botTrack++) * 22;
        const wps = [];
        let sX, sY;
        if ((useTop && aTop) || (!useTop && aBot)) {
          sX = Math.round(a.x + a.width / 2); sY = useTop ? a.y : a.y + a.height;
          wps.push([sX, sY], [sX, corrY]);
        } else {
          const exX = a.x + a.width + 20 + nextRT(a.col) * 14;
          sX = a.x + a.width; sY = Math.round(a.y + a.height / 2 + (useTop ? -12 : 12));
          wps.push([sX, sY], [exX, sY], [exX, corrY]);
          extraBounds.push({ x: sX, y: Math.min(sY, corrY), width: exX - sX + 12, height: Math.abs(corrY - sY) });
        }
        let eX, eY, ang;
        if ((useTop && bTop) || (!useTop && bBot)) {
          eX = Math.round(b.x + b.width / 2); eY = useTop ? b.y : b.y + b.height;
          ang = useTop ? 90 : -90;
          wps.push([eX, corrY], [eX, eY]);
        } else {
          const enX = b.x - 22 - nextLT(b.col) * 14;
          eX = b.x; eY = Math.round(b.y + b.height / 2 + (useTop ? -12 : 12));
          ang = 0;
          wps.push([enX, corrY], [enX, eY], [eX, eY]);
          extraBounds.push({ x: enX - 12, y: Math.min(eY, corrY), width: b.x - enX + 12, height: Math.abs(corrY - eY) });
        }
        const pathD = flowRoundedPolyline(wps, 12);
        const cX1 = wps.length >= 2 ? wps[1][0] : sX;
        const cX2 = wps.length >= 2 ? wps[wps.length - 2][0] : eX;
        extraBounds.push({ x: Math.min(cX1, cX2), y: corrY - 14, width: Math.abs(cX2 - cX1), height: 28 });
        draftEdges.push({ id: e.id, edge: e, pathD, labelX: Math.round((cX1 + cX2) / 2), labelY: corrY, arrowAngleDeg: ang, startX: sX, startY: sY, endX: eX, endY: eY, isBackEdge: true });
      }
    });

    const occupied = [
      ...rawNodes.map((n) => ({ x: n.x - 4, y: n.y - 4, width: n.width + 8, height: n.height + 8 })),
      ...(rawScopeFrame
        ? [{
            x: rawScopeFrame.x,
            y: rawScopeFrame.y,
            width: Math.min(rawScopeFrame.width, Math.max(200, Math.round(rawScopeFrame.label.length * 7.2 + 24))),
            height: 22,
          }]
        : []),
      ...rawBoundaries.flatMap((b) => {
        const capEstW = Math.max(200, Math.round(b.label.length * 7 + 24));
        return b.subBoxes.map((sb) => ({ x: sb.x, y: sb.y, width: Math.min(sb.width, capEstW), height: 19 }));
      }),
    ];
    const cands = [
      [0, 0], [0, -16], [0, 16], [0, -32], [0, 32],
      [-26, -12], [26, -12], [-26, 12], [26, 12],
      [0, -48], [0, 48], [-48, -22], [48, -22], [-48, 22], [48, 22], [0, -66], [0, 66],
    ];
    const rawEdges = draftEdges.map((r) => {
      const rawTxt = r.edge.label || (r.edge.mode !== 'sync' ? r.edge.mode : '');
      if (!rawTxt) return r;
      const pillW = Math.round(Math.min(22, rawTxt.length + 2) * 5.9 + 14);
      const pillH = 19;
      for (let ci = 0; ci < cands.length; ci++) {
        const lx = r.labelX + cands[ci][0], ly = r.labelY + cands[ci][1];
        const bx = { x: Math.round(lx - pillW / 2), y: Math.round(ly - pillH / 2), width: pillW, height: pillH };
        if (!occupied.some((obs) => flowRectsOverlap(bx, obs))) {
          occupied.push(bx);
          extraBounds.push(bx);
          return Object.assign({}, r, { labelX: lx, labelY: ly });
        }
      }
      const fb = { x: Math.round(r.labelX - pillW / 2), y: Math.round(r.labelY - pillH / 2), width: pillW, height: pillH };
      occupied.push(fb);
      extraBounds.push(fb);
      return r;
    });

    if (rawLanes.length > 0) {
      const ceilingItems = [
        ...rawNodes,
        ...(rawScopeFrame ? [rawScopeFrame] : []),
        ...rawBoundaries.flatMap((b) => b.subBoxes),
        ...extraBounds,
      ];
      let topOverlapY = Infinity;
      rawLanes.forEach((lane) => {
        const lx0 = lane.x - 16, lx1 = lane.x + lane.width + 16;
        ceilingItems.forEach((item) => {
          if (item.x < lx1 && item.x + item.width > lx0 && item.y < topOverlapY) topOverlapY = item.y;
        });
      });
      if (Number.isFinite(topOverlapY)) {
        const targetLaneY = Math.min(20, Math.round(topOverlapY - 14));
        if (targetLaneY < 20) rawLanes.forEach((lane) => { lane.y = targetLaneY; });
      }
    }

    // 6. Auto-fit viewBox shift & expansion
    let minX = padX;
    let minY = rawLanes.length > 0 ? 4 : 14;
    let maxX = dir === 'lr' ? cx : Math.max(360, padX + maxRows * nodeW + Math.max(0, maxRows - 1) * 38);
    let maxY = dir === 'lr' ? padTop + contentH + (isZoomed ? 20 : 0) : padTop + totalCols * nodeH + Math.max(0, totalCols - 1) * 76;
    const inc = (r) => {
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxX) maxX = r.x + r.width;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    };
    rawLanes.forEach((l) => inc({ x: l.x, y: l.y - 12, width: l.width, height: 16 }));
    rawNodes.forEach(inc);
    if (rawScopeFrame) inc(rawScopeFrame);
    rawBoundaries.forEach((b) => b.subBoxes.forEach(inc));
    extraBounds.forEach(inc);

    const marginX = 22, marginTop = 16, marginBottom = Math.max(24, padBottom - 12);
    const shiftX = minX < marginX ? Math.round(marginX - minX) : 0;
    const shiftY = minY < marginTop ? Math.round(marginTop - minY) : 0;
    const shiftPath = (d) => {
      if (!shiftX && !shiftY) return d;
      let idx = 0;
      return d.replace(/-?\d+(?:\.\d+)?/g, (ns) => {
        const v = Number.parseFloat(ns);
        const s = (idx % 2 === 0) ? v + shiftX : v + shiftY;
        idx++;
        return String(Math.round(s * 10) / 10);
      });
    };

    const nodes = rawNodes.map((b) => Object.assign({}, b, { x: b.x + shiftX, y: b.y + shiftY }));
    const lanes = rawLanes.map((l) => Object.assign({}, l, { x: l.x + shiftX, y: l.y + shiftY }));
    const scopeFrame = rawScopeFrame ? Object.assign({}, rawScopeFrame, { x: rawScopeFrame.x + shiftX, y: rawScopeFrame.y + shiftY }) : null;
    const boundaries = rawBoundaries.map((b) => Object.assign({}, b, {
      subBoxes: b.subBoxes.map((sb) => ({ x: sb.x + shiftX, y: sb.y + shiftY, width: sb.width, height: sb.height })),
      bridges: [],
    }));
    const edges = rawEdges.map((r) => Object.assign({}, r, {
      pathD: shiftPath(r.pathD),
      labelX: r.labelX + shiftX, labelY: r.labelY + shiftY,
      startX: r.startX + shiftX, startY: r.startY + shiftY,
      endX: r.endX + shiftX, endY: r.endY + shiftY,
    }));
    const width = Math.round(maxX + shiftX + marginX);
    const height = Math.round(maxY + shiftY + marginBottom);

    return { width, height, direction: dir, activeLens, lanes, scopeFrame, boundaries, nodes, edges };
  }

  function initFlowDiagrams(scope) {
    const hosts = Array.from(scope.querySelectorAll('.smd-flow[data-smd-flow]'));
    hosts.forEach((host) => {
      if (host.getAttribute('data-flow-hydrated') === 'true') return;
      host.setAttribute('data-flow-hydrated', 'true');
      let data;
      try { data = JSON.parse(host.getAttribute('data-smd-flow') || '{}'); } catch { return; }
      if (!data || !Array.isArray(data.nodes)) return;

      const stageEl = host.querySelector('.smd-flow-stage');
      const viewportEl = host.querySelector('.smd-flow-viewport');
      const inspectorEl = host.querySelector('[data-flow-inspector]');
      const crumbListEl = host.querySelector('[data-flow-crumb-list]');
      const upBtn = host.querySelector('[data-flow-action="zoom-up"]');
      const zoomPctBtn = host.querySelector('.smd-flow-zoom-pct');
      if (!stageEl || !viewportEl) return;

      const refHrefMap = new Map();
      host.querySelectorAll('.smd-flow-refs a[data-flow-ref]').forEach((a) => {
        refHrefMap.set(a.getAttribute('data-flow-ref'), a.getAttribute('href') || '#');
      });
      const hrefFor = (raw) => refHrefMap.get(raw) || (String(raw).startsWith('#') ? raw : '#' + raw);
      const refLinksHtml = (refs) => {
        if (!refs) return '';
        return Object.entries(refs).filter(([, v]) => Boolean(v)).map(([k, v]) => (
          `<a class="smd-flow-ref-link" href="${escapeHtml(hrefFor(v))}">${escapeHtml(k + ':' + v)}</a>`
        )).join(' ');
      };

      const state = {
        scopeNodeId: null,
        lens: data.defaultLens || 'zone',
        overlay: 'lineage',
        phase: 'all',
        zoomPct: 100,
        paused: false,
        selected: null, // { kind: 'node' | 'edge' | 'boundary', id: string }
      };

      let currentProj = null;
      let currentLayout = null;

      function applyOpticalZoom() {
        const scale = state.zoomPct / 100;
        stageEl.style.transform = scale === 1 ? '' : `scale(${scale})`;
        if (zoomPctBtn) zoomPctBtn.textContent = state.zoomPct + '%';
      }

      function iconGroup(kind, x, y, size) {
        const p = (data.icons && data.icons[kind]) || (data.icons && data.icons.service) || '';
        const sc = (size / 24).toFixed(4);
        return `<g class="smd-flow-glyph" transform="translate(${x},${y}) scale(${sc})" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</g>`;
      }

      function computeOverlayStates(proj) {
        const nodeHeat = new Map();
        const edgeHeat = new Map();
        const nodeOutage = new Map();
        const edgeOutage = new Map();
        const nodeExtraMeta = new Map();

        if (state.overlay === 'compliance') {
          proj.nodes.forEach((pn) => {
            const s = pn.sourceNode;
            if ((s.transforms || []).some((t) => FLOW_PII_GATES.has(t))) {
              nodeHeat.set(pn.id, 'ok');
              nodeExtraMeta.set(pn.id, '⛨ ' + s.transforms.join(','));
            } else if (s.retention) {
              nodeExtraMeta.set(pn.id, 'ret ' + s.retention);
            }
          });
          const pById = new Map(proj.nodes.map((n) => [n.id, n.sourceNode]));
          proj.edges.forEach((pe) => {
            const p = pe.primaryEdge;
            const src = pById.get(pe.from), dst = pById.get(pe.to);
            const crossReg = src && dst && src.region && dst.region && src.region !== 'global' && dst.region !== 'global' && src.region !== dst.region;
            if ((p.data === 'pii' || p.data === 'pci') && !(p.transforms || []).some((t) => FLOW_PII_GATES.has(t))) {
              edgeHeat.set(pe.id, crossReg ? 'crit' : 'warn');
            } else if (p.data === 'masked' || (p.transforms || []).some((t) => FLOW_PII_GATES.has(t))) {
              edgeHeat.set(pe.id, 'ok');
            }
          });
        } else if (state.overlay === 'outage' && state.selected && state.selected.kind === 'node') {
          const origin = state.selected.id;
          nodeOutage.set(origin, 'down');
          const pNodeMap = new Map(proj.nodes.map((n) => [n.id, n]));
          // Walk callers/consumers affected by `origin` going down
          const queue = [origin];
          const visited = new Set([origin]);
          while (queue.length) {
            const cur = queue.shift();
            proj.edges.forEach((pe) => {
              // Both downstream consumers of `cur` and upstream sync callers calling `cur` fail if unguarded
              const isDownstream = pe.from === cur;
              const isSyncCaller = pe.to === cur && pe.mode === 'sync';
              if (!isDownstream && !isSyncCaller) return;
              const otherId = isDownstream ? pe.to : pe.from;
              const other = pNodeMap.get(otherId);
              const p = pe.primaryEdge;
              const buffered = pe.mode === 'async' || pe.mode === 'stream' || pe.mode === 'batch'
                || p.fallback || Boolean(p.resilience) || (other && other.sourceNode.buffered);
              if (buffered) {
                if (!edgeOutage.has(pe.id)) edgeOutage.set(pe.id, 'degraded');
                if (otherId !== origin && !nodeOutage.has(otherId)) nodeOutage.set(otherId, 'degraded');
              } else {
                edgeOutage.set(pe.id, 'hard');
                if (otherId !== origin && nodeOutage.get(otherId) !== 'hard') {
                  nodeOutage.set(otherId, 'hard');
                  if (!visited.has(otherId)) { visited.add(otherId); queue.push(otherId); }
                }
              }
            });
          }
        } else if (state.overlay === 'finops') {
          const costs = proj.nodes.map((n) => n.sourceNode.costMonthly || 0).filter((c) => c > 0);
          const maxC = Math.max(1, ...costs);
          proj.nodes.forEach((pn) => {
            const c = pn.sourceNode.costMonthly;
            if (!c) return;
            nodeHeat.set(pn.id, c >= maxC * 0.7 ? 'crit' : (c >= maxC * 0.35 ? 'warn' : 'ok'));
            nodeExtraMeta.set(pn.id, pn.sourceNode.cost);
          });
          proj.edges.forEach((pe) => {
            const c = pe.primaryEdge.costMonthly;
            if (c) edgeHeat.set(pe.id, c >= 400 ? 'crit' : (c >= 150 ? 'warn' : 'ok'));
          });
        } else if (state.overlay === 'latency') {
          proj.nodes.forEach((pn) => {
            const ms = pn.sourceNode.p99Ms;
            if (ms === null || ms === undefined) return;
            nodeHeat.set(pn.id, ms >= 200 ? 'crit' : (ms >= 30 ? 'warn' : 'ok'));
            nodeExtraMeta.set(pn.id, 'p99 ' + pn.sourceNode.p99);
          });
          proj.edges.forEach((pe) => {
            const ms = pe.primaryEdge.p99Ms;
            if (ms !== null && ms !== undefined) edgeHeat.set(pe.id, ms >= 100 ? 'crit' : (ms >= 15 ? 'warn' : 'ok'));
          });
        } else if (state.overlay === 'saturation') {
          proj.nodes.forEach((pn) => {
            const pct = pn.sourceNode.saturationPct;
            if (pct === null || pct === undefined) return;
            nodeHeat.set(pn.id, pct >= 80 ? 'crit' : (pct >= 60 ? 'warn' : 'ok'));
            nodeExtraMeta.set(pn.id, 'sat ' + pn.sourceNode.saturation);
          });
        }
        return { nodeHeat, edgeHeat, nodeOutage, edgeOutage, nodeExtraMeta };
      }

      function computeLineageHighlight(proj) {
        if (!state.selected) return null;
        if (state.overlay === 'outage' && state.selected.kind === 'node') return null;
        const hiNodes = new Set();
        const hiEdges = new Set();
        const hiBounds = new Set();

        if (state.selected.kind === 'node') {
          const target = state.selected.id;
          hiNodes.add(target);
          // BFS upstream & downstream
          const walk = (dir) => {
            const q = [target];
            const seen = new Set([target]);
            while (q.length) {
              const cur = q.shift();
              proj.edges.forEach((e) => {
                if (dir === 'up' && e.to === cur) {
                  hiEdges.add(e.id);
                  if (!seen.has(e.from)) { seen.add(e.from); hiNodes.add(e.from); q.push(e.from); }
                } else if (dir === 'down' && e.from === cur) {
                  hiEdges.add(e.id);
                  if (!seen.has(e.to)) { seen.add(e.to); hiNodes.add(e.to); q.push(e.to); }
                }
              });
            }
          };
          walk('up');
          walk('down');
        } else if (state.selected.kind === 'edge') {
          const pe = proj.edges.find((e) => e.id === state.selected.id);
          if (pe) {
            hiEdges.add(pe.id);
            hiNodes.add(pe.from);
            hiNodes.add(pe.to);
          }
        } else if (state.selected.kind === 'boundary') {
          const bid = state.selected.id;
          hiBounds.add(bid);
          proj.nodes.forEach((n) => {
            if (!n.stub && n.lenses && n.lenses[state.lens] === bid) hiNodes.add(n.id);
          });
          proj.edges.forEach((e) => {
            if (hiNodes.has(e.from) || hiNodes.has(e.to)) {
              hiEdges.add(e.id);
              hiNodes.add(e.from);
              hiNodes.add(e.to);
            }
          });
        }
        return { hiNodes, hiEdges, hiBounds };
      }

      function renderBreadcrumbs(proj) {
        if (upBtn) upBtn.hidden = proj.scopeNodeId === null;
        if (!crumbListEl) return;
        crumbListEl.innerHTML = proj.breadcrumbs.map((cr, idx) => {
          const isLast = idx === proj.breadcrumbs.length - 1;
          const sep = idx > 0 ? '<span class="smd-flow-crumb-sep" aria-hidden="true">›</span>' : '';
          if (isLast) return `${sep}<span class="smd-flow-crumb-current">${escapeHtml(cr.label)}</span>`;
          return `${sep}<button type="button" class="smd-flow-crumb-btn" data-flow-crumb="${escapeHtml(cr.id || '')}">${escapeHtml(cr.label)}</button>`;
        }).join('');
      }

      function renderInspector(proj, layout, ov) {
        if (!inspectorEl) return;
        const pNodeMap = new Map(proj.nodes.map((n) => [n.id, n]));

        if (!state.selected) {
          if (state.overlay === 'outage') {
            inspectorEl.innerHTML = `<span class="smd-flow-insp-hint"><strong>Outage &amp; Blast-Radius Simulator:</strong> Click any component to simulate it going DOWN and trace hard synchronous cascades vs. queue/fallback degradation.</span>`;
            return;
          }
          if (state.overlay === 'finops') {
            const nodeSpend = proj.nodes.filter((n) => !n.stub).reduce((s, n) => s + (n.sourceNode.costMonthly || 0), 0);
            const edgeSpend = proj.edges.reduce((s, e) => s + (e.primaryEdge.costMonthly || 0), 0);
            let egressCrossings = 0;
            proj.edges.forEach((e) => {
              const a = pNodeMap.get(e.from), b = pNodeMap.get(e.to);
              if (a && b && a.lenses[state.lens] !== b.lenses[state.lens]) egressCrossings++;
            });
            inspectorEl.innerHTML = `<div class="smd-flow-insp-row"><strong>FinOps Cost Summary:</strong> <span class="smd-flow-pill">$${Math.round(nodeSpend + edgeSpend).toLocaleString('en-US')}/mo visible</span> <span class="smd-flow-pill">${egressCrossings} cross-boundary egress flows</span></div>`;
            return;
          }
          if (state.overlay === 'compliance') {
            const piiFlows = proj.edges.filter((e) => e.primaryEdge.data === 'pii' || e.primaryEdge.data === 'pci').length;
            const maskedFlows = proj.edges.filter((e) => e.primaryEdge.data === 'masked' || (e.primaryEdge.transforms || []).length > 0).length;
            inspectorEl.innerHTML = `<div class="smd-flow-insp-row"><strong>Compliance &amp; PII Lineage:</strong> <span class="smd-flow-pill smd-flow-pill-warn">${piiFlows} raw PII/PCI flows</span> <span class="smd-flow-pill smd-flow-pill-ok">${maskedFlows} masked/transformed flows</span></div>`;
            return;
          }
          const scopeText = proj.scopeNode ? `Zoomed inside <strong>${escapeHtml(proj.scopeNode.label)}</strong> (${proj.nodes.filter((n) => !n.stub).length} internals)` : `Overview (${proj.nodes.length} visible components, ${proj.edges.length} flows)`;
          inspectorEl.innerHTML = `<span class="smd-flow-insp-hint">${scopeText}. Click a component for lineage, an arrow for its contract, a boundary for ingress/egress, or ⊕ to zoom inside.</span>`;
          return;
        }

        if (state.selected.kind === 'node') {
          const pn = pNodeMap.get(state.selected.id);
          if (!pn) return;
          const s = pn.sourceNode;
          const pills = [];
          pills.push(`<span class="smd-flow-pill">${escapeHtml(pn.kind)}${pn.tech ? ' · ' + escapeHtml(pn.tech) : ''}</span>`);
          if (s.tier !== null && s.tier !== undefined) pills.push(`<span class="smd-flow-pill${s.tier === 0 ? ' smd-flow-pill-crit' : ''}">Tier-${s.tier}</span>`);
          if (s.ha) pills.push(`<span class="smd-flow-pill">${escapeHtml(s.ha)}</span>`);
          if (s.rto || s.rpo) pills.push(`<span class="smd-flow-pill">RTO ${escapeHtml(s.rto || '—')} / RPO ${escapeHtml(s.rpo || '—')}</span>`);
          if (s.slo) pills.push(`<span class="smd-flow-pill">SLO ${escapeHtml(s.slo)}</span>`);
          if (s.retention) pills.push(`<span class="smd-flow-pill">Retention ${escapeHtml(s.retention)}</span>`);
          if (s.cost) pills.push(`<span class="smd-flow-pill">${escapeHtml(s.cost)}</span>`);
          if (s.p99) pills.push(`<span class="smd-flow-pill">p99 ${escapeHtml(s.p99)}</span>`);
          if (s.saturation) pills.push(`<span class="smd-flow-pill">Sat ${escapeHtml(s.saturation)}</span>`);
          if (s.lifecycle && s.lifecycle !== 'live') pills.push(`<span class="smd-flow-pill smd-flow-pill-warn">${escapeHtml(s.lifecycle)}${s.sunset ? ' (' + escapeHtml(s.sunset) + ')' : ''}</span>`);

          const actions = [];
          if (pn.zoomable) {
            actions.push(`<button type="button" class="smd-flow-chip-btn" data-flow-zoom-into="${escapeHtml(pn.id)}">⊕ Zoom inside (${pn.childCount})</button>`);
          }
          if (pn.drill) {
            actions.push(`<a class="smd-flow-ref-link" href="${escapeHtml(hrefFor(pn.drill))}">↗ Drill diagram (${escapeHtml(pn.drill)})</a>`);
          }

          if (state.overlay === 'outage') {
            let hardCount = 0, degCount = 0;
            ov.nodeOutage.forEach((val, nid) => { if (nid !== pn.id) { if (val === 'hard') hardCount++; else if (val === 'degraded') degCount++; } });
            inspectorEl.innerHTML =
              `<div class="smd-flow-insp-row"><strong>Simulated Outage: ${escapeHtml(pn.label)} DOWN</strong> ` +
              `<span class="smd-flow-pill smd-flow-pill-crit">${hardCount} Hard Cascading Outage</span> ` +
              `<span class="smd-flow-pill smd-flow-pill-warn">${degCount} Gracefully Degraded / Buffered</span> ${pills.join(' ')} ${refLinksHtml(s.refs)}</div>`;
            return;
          }

          const myGroup = pn.lenses && pn.lenses[state.lens];
          const upChips = proj.edges.filter((e) => e.to === pn.id).map((e) => {
            const other = pNodeMap.get(e.from);
            const cross = other && state.lens !== 'none' && (other.lenses && other.lenses[state.lens]) !== myGroup ? ' ⇄' : '';
            return `<button type="button" class="smd-flow-chip-btn" data-flow-select-node="${escapeHtml(e.from)}">← ${escapeHtml((other && other.label) || e.from)}${cross}</button>`;
          }).join(' ');
          const downChips = proj.edges.filter((e) => e.from === pn.id).map((e) => {
            const other = pNodeMap.get(e.to);
            const cross = other && state.lens !== 'none' && (other.lenses && other.lenses[state.lens]) !== myGroup ? ' ⇄' : '';
            return `<button type="button" class="smd-flow-chip-btn" data-flow-select-node="${escapeHtml(e.to)}">→ ${escapeHtml((other && other.label) || e.to)}${cross}</button>`;
          }).join(' ');

          inspectorEl.innerHTML =
            `<div class="smd-flow-insp-row"><strong>${escapeHtml(pn.label)}</strong> <code>${escapeHtml(s.id)}</code> ${pills.join(' ')} ${actions.join(' ')} ${refLinksHtml(s.refs)}</div>` +
            ((upChips || downChips) ? `<div class="smd-flow-insp-row">${upChips} ${downChips}</div>` : '');
          return;
        }

        if (state.selected.kind === 'edge') {
          const pe = proj.edges.find((e) => e.id === state.selected.id);
          if (!pe) return;
          const p = pe.primaryEdge;
          const pills = [`<span class="smd-flow-pill">mode: ${escapeHtml(pe.mode)}</span>`];
          if (p.auth) pills.push(`<span class="smd-flow-pill">auth: ${escapeHtml(p.auth)}</span>`);
          if (p.compat) pills.push(`<span class="smd-flow-pill">compat: ${escapeHtml(p.compat)}</span>`);
          if (p.throughput) pills.push(`<span class="smd-flow-pill">${escapeHtml(p.throughput)}</span>`);
          if (p.delivery) pills.push(`<span class="smd-flow-pill">${escapeHtml(p.delivery)}${p.idempotent ? ' (idempotent)' : ''}</span>`);
          if (p.data) pills.push(`<span class="smd-flow-pill${p.data === 'pii' || p.data === 'pci' ? ' smd-flow-pill-warn' : ''}">data: ${escapeHtml(p.data)}</span>`);
          if (p.transforms && p.transforms.length) pills.push(`<span class="smd-flow-pill smd-flow-pill-ok">⛨ ${escapeHtml(p.transforms.join(', '))}</span>`);
          if (p.resilience) pills.push(`<span class="smd-flow-pill">resilience: ${escapeHtml(p.resilience)}</span>`);
          if (p.p99) pills.push(`<span class="smd-flow-pill">p99: ${escapeHtml(p.p99)}</span>`);
          if (p.cost) pills.push(`<span class="smd-flow-pill">cost: ${escapeHtml(p.cost)}</span>`);
          if (pe.rolledUpCount > 1) pills.push(`<span class="smd-flow-pill">${pe.rolledUpCount} rolled-up leaf flows</span>`);

          inspectorEl.innerHTML =
            `<div class="smd-flow-insp-row"><strong>Edge Contract:</strong> <code>${escapeHtml(p.from)} ${escapeHtml(p.op)} ${escapeHtml(p.to)}</code>` +
            `${pe.label ? ` "${escapeHtml(pe.label)}"` : ''} ${pills.join(' ')} ${refLinksHtml(p.refs)}</div>`;
          return;
        }

        if (state.selected.kind === 'boundary') {
          const lb = layout.boundaries.find((b) => b.boundaryId === state.selected.id);
          if (!lb) return;
          const mSet = new Set(lb.memberIds);
          const ingressCount = proj.edges.filter((e) => !mSet.has(e.from) && mSet.has(e.to)).length;
          const egressCount = proj.edges.filter((e) => mSet.has(e.from) && !mSet.has(e.to)).length;
          const pills = [
            `<span class="smd-flow-pill">${lb.memberIds.length} components</span>`,
            `<span class="smd-flow-pill">⇄ ${ingressCount} ingress · ${egressCount} egress</span>`,
          ];
          if (lb.trust) pills.push(`<span class="smd-flow-pill">trust: ${escapeHtml(lb.trust)}</span>`);
          if (lb.cidr) pills.push(`<span class="smd-flow-pill">${escapeHtml(lb.cidr)}</span>`);
          if (lb.region) pills.push(`<span class="smd-flow-pill">region: ${escapeHtml(lb.region)}</span>`);
          if (lb.egressCost) pills.push(`<span class="smd-flow-pill">egress: ${escapeHtml(lb.egressCost)}</span>`);

          inspectorEl.innerHTML =
            `<div class="smd-flow-insp-row"><strong>Boundary: ${escapeHtml(lb.label)}</strong> (${escapeHtml(lb.lens)}) ${pills.join(' ')} ${refLinksHtml(lb.boundary && lb.boundary.refs)}</div>`;
        }
      }

      function renderDiagram() {
        currentProj = flowProjectScope(data, state.scopeNodeId, state.phase);
        currentLayout = flowLayoutScope(data, currentProj, state.lens);
        const ov = computeOverlayStates(currentProj);
        const hi = computeLineageHighlight(currentProj);

        const lanesHtml = currentLayout.lanes.map((l) => (
          `<g class="smd-flow-lane" aria-hidden="true"><text x="${Math.round(l.x + l.width / 2)}" y="${l.y}" text-anchor="middle" class="smd-flow-lane-title">${escapeHtml(truncFlow(l.label, 24))}</text></g>`
        )).join('');

        const frameHtml = currentLayout.scopeFrame
          ? `<g class="smd-flow-scope-frame"><title>${escapeHtml(currentLayout.scopeFrame.label)}</title><rect x="${currentLayout.scopeFrame.x}" y="${currentLayout.scopeFrame.y}" width="${currentLayout.scopeFrame.width}" height="${currentLayout.scopeFrame.height}" rx="12" ry="12"/><text x="${currentLayout.scopeFrame.x + 12}" y="${currentLayout.scopeFrame.y + 17}" class="smd-flow-scope-title">${escapeHtml(truncFlow(currentLayout.scopeFrame.label, Math.max(18, Math.floor((currentLayout.scopeFrame.width - 24) / 7))))}</text></g>`
          : '';

        const boundsHtml = currentLayout.boundaries.map((b) => {
          const stroke = 'var(--smd-' + b.color + ', var(--smd-indigo))';
          const fill = 'var(--smd-' + b.color + '-soft, var(--smd-indigo-soft))';
          const badges = [b.cidr, b.region, b.trust ? 'trust:' + b.trust : '', b.egressCost ? 'egress:' + b.egressCost : ''].filter(Boolean).join(' · ');
          const sel = state.selected && state.selected.kind === 'boundary' && state.selected.id === b.boundaryId ? ' data-selected="true"' : '';
          const dim = hi && state.selected.kind === 'boundary' && !hi.hiBounds.has(b.boundaryId) ? ' data-dimmed="true"' : '';
          const bridges = b.bridges.map((br) => `<line x1="${br.x1}" y1="${br.y1}" x2="${br.x2}" y2="${br.y2}" class="smd-flow-boundary-bridge" style="stroke:${stroke}"/>`).join('');
          const rects = b.subBoxes.map((sb, idx) => {
            const cap = idx === 0 ? (badges ? `${b.label} (${badges})` : b.label) : `${b.label} (cont.)`;
            return `<rect x="${sb.x}" y="${sb.y}" width="${sb.width}" height="${sb.height}" rx="10" ry="10" class="smd-flow-boundary-rect" style="stroke:${stroke};fill:${fill}"/><text x="${sb.x + 10}" y="${sb.y + 14}" class="smd-flow-boundary-label" style="fill:${stroke}">${escapeHtml(truncFlow(cap, Math.max(16, Math.floor(sb.width / 6.5))))}</text>`;
          }).join('');
          return `<g class="smd-flow-boundary" data-flow-boundary="${escapeHtml(b.boundaryId)}"${sel}${dim} tabindex="0" role="button" aria-label="${escapeHtml('Boundary ' + b.label)}">${bridges}${rects}</g>`;
        }).join('');

        const edgesHtml = currentLayout.edges.map((r) => {
          const e = r.edge;
          const p = e.primaryEdge;
          const cls = [
            'smd-flow-edge',
            'smd-flow-edge-' + e.mode.replace(/[^a-z0-9-]/g, ''),
            e.dotted || p.fallback ? 'smd-flow-edge-dotted' : '',
            p.lifecycle ? 'smd-flow-lifecycle-' + p.lifecycle : '',
          ].filter(Boolean).join(' ');
          const sel = state.selected && state.selected.kind === 'edge' && state.selected.id === r.id ? ' data-selected="true"' : '';
          const dim = hi && !hi.hiEdges.has(r.id) ? ' data-dimmed="true"' : '';
          const heat = ov.edgeHeat.has(r.id) ? ` data-heat="${ov.edgeHeat.get(r.id)}"` : '';
          const out = ov.edgeOutage.has(r.id) ? ` data-outage="${ov.edgeOutage.get(r.id)}"` : '';
          const arrow = `<polygon points="0,0 -8,-3.8 -8,3.8" transform="translate(${r.endX},${r.endY}) rotate(${r.arrowAngleDeg})" class="smd-flow-arrow"/>`;
          const bi = e.bidirectional ? `<polygon points="0,0 8,-3.8 8,3.8" transform="translate(${r.startX},${r.startY}) rotate(${r.arrowAngleDeg})" class="smd-flow-arrow"/>` : '';
          const tag = e.mode === 'batch' ? '⏱ ' : (e.mode === 'stream' || e.mode === 'async' ? '≋ ' : '');
          let lblText = e.label ? tag + truncFlow(e.label, 20) : (e.mode !== 'sync' ? e.mode : '');
          if (state.overlay === 'compliance' && p.data && p.data !== 'internal' && p.data !== 'public') {
            lblText = `[${p.data.toUpperCase()}] ${truncFlow(e.label, 12)}`;
          } else if (state.overlay === 'finops' && p.cost) {
            lblText = `${p.cost} · ${truncFlow(e.label, 11)}`;
          }
          const pillW = lblText ? Math.round(lblText.length * 5.9 + 14) : 0;
          const lbl = lblText
            ? `<g class="smd-flow-edge-tag"><rect x="${Math.round(r.labelX - pillW / 2)}" y="${Math.round(r.labelY - 9.5)}" width="${pillW}" height="19" rx="5" ry="5" class="smd-flow-edge-pill"/><text x="${r.labelX}" y="${Math.round((r.labelY + 3.5) * 10) / 10}" text-anchor="middle" class="smd-flow-edge-label">${escapeHtml(lblText)}</text></g>`
            : '';
          return `<g class="${cls}" data-flow-edge="${escapeHtml(r.id)}"${sel}${dim}${heat}${out} tabindex="0" role="button" aria-label="${escapeHtml('Flow ' + e.from + ' to ' + e.to)}"><path d="${r.pathD}" class="smd-flow-edge-hit" fill="none"/><path d="${r.pathD}" class="smd-flow-edge-line" fill="none"/><path d="${r.pathD}" class="smd-flow-edge-pulse" fill="none" aria-hidden="true"/>${arrow}${bi}${lbl}</g>`;
        }).join('');

        const nodesHtml = currentLayout.nodes.map((bx) => {
          const n = bx.node, s = n.sourceNode, x = bx.x, y = bx.y, w = bx.width, h = bx.height;
          const sel = state.selected && state.selected.kind === 'node' && state.selected.id === n.id ? ' data-selected="true"' : '';
          const dim = hi && !hi.hiNodes.has(n.id) ? ' data-dimmed="true"' : '';
          const heat = ov.nodeHeat.has(n.id) ? ` data-heat="${ov.nodeHeat.get(n.id)}"` : '';
          const out = ov.nodeOutage.has(n.id) ? ` data-outage="${ov.nodeOutage.get(n.id)}"` : '';

          if (n.stub) {
            const sl = n.stub === 'ingress' ? '◀ ' + n.label : n.label + ' ▶';
            return `<g class="smd-flow-node smd-flow-node-stub" data-flow-node="${escapeHtml(n.id)}" data-flow-jump="${escapeHtml(n.stubJumpScope || '')}"${sel}${dim}${out} tabindex="0" role="button" aria-label="${escapeHtml('External ' + n.stub + ' ' + n.label)}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8" class="smd-flow-card"/>${iconGroup(n.kind, x + 10, y + 10, 15)}<text x="${x + 31}" y="${y + 22}" class="smd-flow-node-title">${escapeHtml(truncFlow(sl, 16))}</text><text x="${x + 31}" y="${y + 38}" class="smd-flow-node-sub">${escapeHtml(n.stub === 'ingress' ? 'External caller' : 'External consumer')}</text></g>`;
          }

          const cls = ['smd-flow-node', 'smd-flow-kind-' + n.kind, 'smd-flow-lifecycle-' + (s.lifecycle || 'live'), n.zoomable ? 'smd-flow-node-zoomable' : ''].filter(Boolean).join(' ');
          const stack = n.zoomable ? `<rect x="${x + 4}" y="${y + 4}" width="${w}" height="${h}" rx="9" ry="9" class="smd-flow-card-stack" aria-hidden="true"/>` : '';
          const subParts = [n.tech || n.kind];
          if (s.tier !== null && s.tier !== undefined) subParts.push('T' + s.tier);
          if (s.retention) subParts.push(s.retention);
          if (s.sunset) subParts.push('sunset ' + s.sunset);

          let badge = '';
          if (ov.nodeOutage.has(n.id)) {
            const st = ov.nodeOutage.get(n.id);
            const txt = st === 'down' ? 'DOWN' : (st === 'hard' ? 'OUTAGE' : 'BUFFERED');
            const bw = txt.length * 6.2 + 10;
            badge = `<g class="smd-flow-tier0-pill"><rect x="${x + w - bw - 6}" y="${y + 7}" width="${bw}" height="16" rx="5" ry="5"/><text x="${Math.round(x + w - bw / 2 - 6)}" y="${y + 18.5}" text-anchor="middle">${txt}</text></g>`;
          } else if (n.zoomable) {
            const txt = '⊕ ' + n.childCount;
            const bw = Math.max(32, txt.length * 6.5 + 10);
            badge = `<g class="smd-flow-expand-pill" data-flow-zoom-into="${escapeHtml(n.id)}"><rect x="${x + w - bw - 7}" y="${y + 7}" width="${bw}" height="17" rx="8.5" ry="8.5"/><text x="${Math.round(x + w - bw / 2 - 7)}" y="${y + 19}" text-anchor="middle">${escapeHtml(txt)}</text></g>`;
          } else if (n.drill) {
            badge = `<g class="smd-flow-drill-pill" data-flow-drill-ref="${escapeHtml(n.drill)}"><rect x="${x + w - 33}" y="${y + 7}" width="26" height="17" rx="8.5" ry="8.5"/><text x="${x + w - 20}" y="${y + 19}" text-anchor="middle">↗</text></g>`;
          } else if (s.tier === 0) {
            badge = `<g class="smd-flow-tier0-pill" aria-hidden="true"><rect x="${x + w - 31}" y="${y + 7}" width="24" height="16" rx="5" ry="5"/><text x="${x + w - 19}" y="${y + 18.5}" text-anchor="middle">T0</text></g>`;
          }

          const metaParts = [];
          if (ov.nodeExtraMeta.has(n.id)) metaParts.push(ov.nodeExtraMeta.get(n.id));
          if (s.ha) metaParts.push(s.ha);
          if (s.cost && state.overlay !== 'finops') metaParts.push(s.cost);
          if (s.p99 && state.overlay !== 'latency') metaParts.push('p99 ' + s.p99);
          const metaLine = metaParts.length ? `<text x="${x + 10}" y="${y + 57}" class="smd-flow-node-meta">${escapeHtml(truncFlow(metaParts.join(' · '), 31))}</text>` : '';

          return `<g class="${cls}" data-flow-node="${escapeHtml(n.id)}"${sel}${dim}${heat}${out} tabindex="0" role="button" aria-label="${escapeHtml(n.label + ' (' + n.kind + ')')}">${stack}<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" ry="9" class="smd-flow-card"/><rect x="${x + 9}" y="${y + 11}" width="26" height="26" rx="6" ry="6" class="smd-flow-icon-box" aria-hidden="true"/>${iconGroup(n.kind, x + 14, y + 16, 16)}<text x="${x + 42}" y="${y + 24}" class="smd-flow-node-title">${escapeHtml(truncFlow(n.label, badge ? 16 : 22))}</text><text x="${x + 42}" y="${y + 41}" class="smd-flow-node-sub">${escapeHtml(truncFlow(subParts.join(' · '), 24))}</text>${metaLine}${badge}</g>`;
        }).join('');

        const aria = (data.title || 'Architecture flow') + ' — ' + currentProj.nodes.length + ' visible nodes';
        stageEl.innerHTML = `<svg class="smd-flow-svg" viewBox="0 0 ${currentLayout.width} ${currentLayout.height}" width="${currentLayout.width}" height="${currentLayout.height}" role="group" aria-label="${escapeHtml(aria)}"><title>${escapeHtml(aria)}</title>${lanesHtml}${frameHtml}<g class="smd-flow-boundaries">${boundsHtml}</g><g class="smd-flow-edges">${edgesHtml}</g><g class="smd-flow-nodes">${nodesHtml}</g></svg>`;

        renderBreadcrumbs(currentProj);
        renderInspector(currentProj, currentLayout, ov);
        applyOpticalZoom();
      }

      // Event Delegation inside this `.smd-flow` widget
      host.addEventListener('change', (e) => {
        const sel = e.target && e.target.closest && e.target.closest('[data-flow-select]');
        if (!sel) return;
        const kind = sel.getAttribute('data-flow-select');
        if (kind === 'lens') state.lens = sel.value;
        else if (kind === 'overlay') state.overlay = sel.value;
        else if (kind === 'phase') { state.phase = sel.value; state.selected = null; }
        renderDiagram();
      });

      host.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;

        const zoomInto = t.closest('[data-flow-zoom-into]');
        if (zoomInto) {
          e.stopPropagation();
          state.scopeNodeId = zoomInto.getAttribute('data-flow-zoom-into') || null;
          state.selected = null;
          renderDiagram();
          return;
        }

        const drillEl = t.closest('[data-flow-drill-ref]');
        if (drillEl) {
          e.stopPropagation();
          const raw = drillEl.getAttribute('data-flow-drill-ref');
          const anchor = host.querySelector(`.smd-flow-refs a[data-flow-ref="${CSS.escape ? CSS.escape(raw) : raw}"]`);
          if (anchor) anchor.click();
          return;
        }

        const crumb = t.closest('[data-flow-crumb]');
        if (crumb) {
          state.scopeNodeId = crumb.getAttribute('data-flow-crumb') || null;
          state.selected = null;
          renderDiagram();
          return;
        }

        const selectChip = t.closest('[data-flow-select-node]');
        if (selectChip) {
          state.selected = { kind: 'node', id: selectChip.getAttribute('data-flow-select-node') };
          renderDiagram();
          return;
        }

        const actBtn = t.closest('[data-flow-action]');
        if (actBtn) {
          const act = actBtn.getAttribute('data-flow-action');
          if (act === 'zoom-up' && state.scopeNodeId) {
            const parts = state.scopeNodeId.split('.');
            state.scopeNodeId = parts.length > 1 ? parts.slice(0, -1).join('.') : null;
            state.selected = null;
            renderDiagram();
          } else if (act === 'opt-in') {
            state.zoomPct = Math.min(220, state.zoomPct + 20);
            applyOpticalZoom();
          } else if (act === 'opt-out') {
            state.zoomPct = Math.max(50, state.zoomPct - 20);
            applyOpticalZoom();
          } else if (act === 'opt-reset') {
            state.zoomPct = 100;
            applyOpticalZoom();
          } else if (act === 'toggle-live') {
            state.paused = !state.paused;
            host.setAttribute('data-flow-paused', state.paused ? 'true' : 'false');
            actBtn.setAttribute('aria-pressed', state.paused ? 'false' : 'true');
            actBtn.textContent = state.paused ? '⏸ Paused' : '● Live';
          }
          return;
        }

        const nodeEl = t.closest('[data-flow-node]');
        if (nodeEl) {
          const nid = nodeEl.getAttribute('data-flow-node');
          state.selected = (state.selected && state.selected.kind === 'node' && state.selected.id === nid) ? null : { kind: 'node', id: nid };
          renderDiagram();
          return;
        }

        const edgeEl = t.closest('[data-flow-edge]');
        if (edgeEl) {
          const eid = edgeEl.getAttribute('data-flow-edge');
          state.selected = (state.selected && state.selected.kind === 'edge' && state.selected.id === eid) ? null : { kind: 'edge', id: eid };
          renderDiagram();
          return;
        }

        const boundEl = t.closest('[data-flow-boundary]');
        if (boundEl) {
          const bid = boundEl.getAttribute('data-flow-boundary');
          state.selected = (state.selected && state.selected.kind === 'boundary' && state.selected.id === bid) ? null : { kind: 'boundary', id: bid };
          renderDiagram();
          return;
        }

        // Empty canvas background click clears active selection
        if ((t === viewportEl || t.classList.contains('smd-flow-svg')) && state.selected) {
          state.selected = null;
          renderDiagram();
        }
      });

      host.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (state.selected) {
            e.preventDefault();
            state.selected = null;
            renderDiagram();
          } else if (state.scopeNodeId) {
            e.preventDefault();
            const parts = state.scopeNodeId.split('.');
            state.scopeNodeId = parts.length > 1 ? parts.slice(0, -1).join('.') : null;
            renderDiagram();
          }
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          const t = e.target;
          if (!t || !t.closest || t.tagName === 'BUTTON' || t.tagName === 'SELECT' || t.tagName === 'A') return;
          const nodeEl = t.closest('[data-flow-node]');
          const edgeEl = t.closest('[data-flow-edge]');
          const boundEl = t.closest('[data-flow-boundary]');
          if (nodeEl || edgeEl || boundEl) {
            e.preventDefault();
            t.click();
          }
        }
      });

      // Drag-to-pan on `.smd-flow-viewport`
      let pan = null;
      viewportEl.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const t = e.target;
        if (t && t.closest && t.closest('[data-flow-node],[data-flow-edge],[data-flow-boundary],button,select,a')) return;
        pan = { x: e.clientX, y: e.clientY, left: viewportEl.scrollLeft, top: viewportEl.scrollTop };
        viewportEl.classList.add('smd-flow-panning');
      });
      window.addEventListener('mousemove', (e) => {
        if (!pan) return;
        viewportEl.scrollLeft = pan.left - (e.clientX - pan.x);
        viewportEl.scrollTop = pan.top - (e.clientY - pan.y);
      });
      window.addEventListener('mouseup', () => {
        if (!pan) return;
        pan = null;
        viewportEl.classList.remove('smd-flow-panning');
      });
    });
  }

  /** Synchronous work (tabs, details, cached diagrams) is done when this returns; the promise settles after new diagrams render. */
  async function hydrate(scope, heights) {
    applyTheme();
    initTabs(scope);
    initDetails(scope);
    addCopyButtons(scope);
    initAcceptanceGwt(scope);
    initExamplePairs(scope);
    initAlternatives(scope);
    initCompare(scope);
    initSchemaWidgets(scope);
    initGateCounters(scope);
    initLensBar(scope);
    initPreviewViewTabs();
    initGraphExplorer(scope);
    initFlowDiagrams(scope);
    refreshScrollers();
    await renderDiagrams(scope, heights);
    refreshScrollers();
    if (vscode && isPreview) {
      // Lets the extension (and its tests) know what actually rendered.
      vscode.postMessage({
        type: 'rendered',
        diagrams: document.querySelectorAll('.smd-diagram svg').length,
        errors: document.querySelectorAll('.smd-error').length,
        math: document.querySelectorAll('.katex').length,
        tabs: document.querySelectorAll('.smd-tabs.smd-js').length,
        theme: html.getAttribute('data-smd-theme'),
        reused: reusedDiagrams,
        top: (captureAnchor() || { line: 0 }).line,
        restore: intent ? 'waiting' : restoredFrom,
      });
    }
  }

  // Editor integration (VS Code only)
  function lineOf(el) {
    const node = el && el.closest ? el.closest('[data-line]') : null;
    return node ? Number(node.getAttribute('data-line')) : null;
  }

  // The preview remembers which source line is at the top of the viewport (plus the offset into
  // that element) rather than a pixel position, so re-renders and edits above don't move it.
  //
  // In VS Code the page is torn down while its panel is hidden and loads again when it is shown, and a
  // render sent to it meanwhile is lost. So a line number is kept with the document version it belongs to
  // (`place`), the extension sends every line edit with the version it produced, and mapAnchor() applies
  // the edits made after the place's version: the same result whichever of them the page saw before.
  let generation = 0;

  function lineItems() {
    const items = [];
    document.querySelectorAll('#smd-root [data-line]').forEach((el) => {
      if (!el.getClientRects().length) return; // hidden tab pane or closed details
      items.push({ line: Number(el.getAttribute('data-line')), top: el.getBoundingClientRect().top + window.scrollY });
    });
    return items;
  }

  function captureAnchor() {
    return window.scrollY > 0 ? pickAnchor(lineItems(), window.scrollY) : null;
  }

  /**
   * False when there is nothing to scroll in yet: a page loads without layout while its frame isn't displayed,
   * and with a layout that won't last while the frame has no size.
   */
  function restoreAnchor(a) {
    if (!a) return true;
    const items = window.innerWidth > 0 && window.innerHeight > 0 ? lineItems() : [];
    if (!items.length) return false;
    const { index, exact } = findLine(items, a.line);
    if (index >= 0) window.scrollTo({ top: items[index].top + (exact ? a.offset : 0) });
    return true;
  }

  /**
   * Restore now, and again once diagrams have rendered unless the user scrolled meanwhile.
   * Returns what the first restoreAnchor() did.
   */
  function keepAnchor(a, rendering) {
    const gen = ++generation;
    const shown = restoreAnchor(a);
    const y = window.scrollY;
    rendering.then(() => {
      if (a && gen === generation && window.scrollY === y) restoreAnchor(a);
    });
    return shown;
  }

  /** Show the place that is still waiting, if the page can by now; then save it, which also tells the extension. */
  function settle() {
    // A place newer than the document shown waits for the render of that version, which is on its way.
    if (!intent || intent.version > pageVersion || !restoreAnchor(intent.anchor)) return;
    intent = null;
    place = { anchor: captureAnchor(), version: pageVersion };
    saveState();
  }

  /** The rendered document changed (a message from the extension, or from the playground's editor). */
  function applyUpdate(msg) {
    html.setAttribute('data-smd-theme-pref', msg.themePref || 'auto');
    const root = document.getElementById('smd-root');
    const graphRoot = document.getElementById('smd-graph-root');
    const y = window.scrollY;
    const version = typeof msg.version === 'number' ? msg.version : pageVersion;
    // A place that is still waiting counts, not what the viewport shows meanwhile.
    const from = intent || { anchor: captureAnchor(), version: pageVersion };
    const a = mapAnchor(from.anchor, from.version, version, msg);
    const heights = diagramHeights();
    root.innerHTML = msg.html;
    if (graphRoot && typeof msg.graphHtml === 'string') {
      graphRoot.innerHTML = msg.graphHtml;
      initGraphExplorer(graphRoot);
    }
    if (typeof msg.graphSummary === 'string') {
      const countEl = document.getElementById('smd-view-graph-count');
      if (countEl) countEl.textContent = msg.graphSummary;
    }
    pageVersion = version;
    const rendering = hydrate(root, heights);
    const shown = keepAnchor(a, rendering);
    if (!a) window.scrollTo({ top: y });
    intent = (shown || !vscode) ? null : { anchor: a, version };
    place = { anchor: intent ? a : captureAnchor(), version };
    saveState();
  }

  /** What the extension embedded in the page: the document version, the line edits it knows and the last place it heard of. */
  function embeddedSync() {
    const root = document.getElementById('smd-root');
    try {
      const sync = JSON.parse((root && root.dataset.smdSync) || 'null');
      if (sync && typeof sync.version === 'number') return sync;
    } catch { /* fall through */ }
    return { version: 0 };
  }

  /**
   * Coming back after the panel was hidden (the page is new, its state is not): go to the saved place,
   * brought up to date with the edits made since it was saved.
   */
  function restorePlace(rendering) {
    const sync = embeddedSync();
    pageVersion = sync.version;
    const mine = place;
    place = newerPlace(mine, sync.position);
    if (!place) return;
    restoredFrom = place === mine ? 'state' : 'host';
    const a = mapAnchor(place.anchor, place.version, pageVersion, sync);
    const shown = keepAnchor(a, rendering);
    if (place.version > pageVersion) intent = place;
    else if (!shown) intent = { anchor: a, version: pageVersion };
  }

  function scrollToLine(line) {
    let best = null;
    document.querySelectorAll('#smd-root [data-line]').forEach((el) => {
      const l = Number(el.getAttribute('data-line'));
      if (l <= line && (!best || l >= Number(best.getAttribute('data-line')))) best = el;
    });
    if (best) window.scrollTo({ top: best.getBoundingClientRect().top + window.scrollY - 12 });
    else if (line <= 0) window.scrollTo({ top: 0 });
  }

  document.addEventListener('click', (e) => {
    const target = e.target;
    if (target.classList && target.classList.contains('smd-task-box')) {
      if (vscode) {
        vscode.postMessage({ type: 'toggleTask', line: Number(target.getAttribute('data-task-line')) });
      }
      return;
    }
    const a = target.closest && target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    if (href.startsWith('#')) {
      e.preventDefault();
      const el = document.getElementById(fragmentId(href.slice(1)));
      if (!el) return;
      el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      // Move focus too, as following the link would, so Tab continues from the target.
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
      return;
    }
    if (vscode) {
      e.preventDefault();
      vscode.postMessage({ type: 'openLink', href });
    }
  });

  document.addEventListener('dblclick', (e) => {
    const line = lineOf(e.target);
    if (vscode && isPreview && line !== null) vscode.postMessage({ type: 'revealLine', line });
  });

  // Renders and scroll sync from the VS Code extension only. Static sites and exported pages never accept
  // cross-origin window messages; the playground delivers updates over its authenticated MessageChannel port.
  if (vscode && isPreview) {
    window.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'update') {
        applyUpdate(msg);
      } else if (msg.type === 'scrollToLine') {
        scrollToLine(msg.line);
      } else if (msg.type === 'selectViewTab' && typeof msg.tab === 'string') {
        selectPreviewViewTab(msg.tab, false);
      }
    });
  }

  // Follow VS Code / OS theme changes.
  new MutationObserver(() => { if (applyTheme()) rerenderDiagrams(); })
    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (applyTheme()) rerenderDiagrams(); });
  }

  // Closed <details> can't be opened on paper, so open them for printing and close them again after.
  // `smd pdf` dispatches beforeprint itself, because headless printing doesn't.
  let openedForPrint = [];
  window.addEventListener('beforeprint', () => {
    openedForPrint = Array.from(document.querySelectorAll('details:not([open])'));
    openedForPrint.forEach((d) => { d.open = true; });
  });
  window.addEventListener('afterprint', () => {
    openedForPrint.forEach((d) => { d.open = false; });
    openedForPrint = [];
  });

  // For the page's other scripts (the Block Editor's)
  window.smdRuntime = Object.freeze({
    /** 'preview' or 'block-editor', from <body data-smd-mode>. */
    mode,
    /** The page's one acquireVsCodeApi() handle; null outside VS Code. */
    vscode,
    /**
     * Build tabs, details state, copy buttons and diagrams inside `scope` (an element just rendered; the whole page
     * when left out). Other elements keep their state. Resolves once its diagrams have rendered.
     */
    hydrate: (scope) => hydrate(scope || document),
    /** Tell screen readers something without moving focus. */
    announce: (text) => {
      ensureLiveRegion();
      announce(text);
    },
    /** What the page's other scripts saved with saveAppState(), kept across the panel being hidden. */
    appState: () => appState,
    /** Save state of the page's other scripts with the runtime's own (use this rather than vscode.setState()). */
    saveAppState: (value) => {
      appState = value;
      saveState();
    },
    /** Playground-only update entry point called from previewLinks.ts over its authenticated MessageChannel port. */
    ...(mode === 'playground'
      ? {
          applyMessage: (msg) => {
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'update') applyUpdate(msg);
            else if (msg.type === 'scrollToLine') scrollToLine(msg.line);
          },
        }
      : {}),
  });

  const rendering = hydrate(document);
  // data-smd-ready: diagrams rendered and fonts loaded, so the page can be printed (smd pdf waits for it).
  Promise.all([rendering, document.fonts ? document.fonts.ready : null])
    .catch(() => undefined)
    .finally(() => html.setAttribute('data-smd-ready', 'true'));
  // Coming back where the reader was, and keeping the extension posted.
  if (vscode && isPreview) {
    restorePlace(rendering);
    // A page that loaded before its frame was displayed gets its size, and with it a layout, later.
    window.addEventListener('resize', settle);
    if (typeof ResizeObserver === 'function') new ResizeObserver(settle).observe(html);
    let scrollTimer;
    window.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        // While a place is waiting, the viewport is not where the reader left it: don't save that instead.
        if (intent) {
          settle();
          return;
        }
        place = { anchor: captureAnchor(), version: pageVersion };
        saveState();
      }, 150);
    }, { passive: true });
    vscode.postMessage({ type: 'ready' });
  }
})();

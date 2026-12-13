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
  const SCROLLERS = '.smd-code pre, .smd-table-wrap, .smd-diagram, .smd-math-block, .smd-risk-matrix-wrap';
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

// The page's tabs, following the WAI-ARIA tabs pattern: click a tab, or use the arrow keys,
// Home and End on the tab row. The open tab is kept in the address (#control, #sequences,
// #script, #settings), so a reload or a bookmark opens the same tab.

export function setupTabs(tablist) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const nameOf = (tab) => tab.id.replace(/^tab-/, "");

  function select(tab, { focus = false } = {}) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    }
    if (focus) tab.focus();
    history.replaceState(null, "", `#${nameOf(tab)}`);
  }

  for (const tab of tabs) tab.onclick = () => select(tab);
  tablist.onkeydown = (e) => {
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    select(tabs[(next + tabs.length) % tabs.length], { focus: true });
  };

  select(tabs.find(t => `#${nameOf(t)}` === location.hash) ?? tabs[0]);
}

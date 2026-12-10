'use strict';
(function () {
  let catalog = { sets: [], stats: {} };
  let installerPlan = null;
  let workspaceTitle = null;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const tr = (key, fallback) => window.t?.(key, fallback) || fallback;
  if (!document.querySelector('link[data-package-library-style]')) {
    const link = document.createElement('link');
    Object.assign(link, { rel: 'stylesheet', href: 'styles/package-library.css' });
    link.dataset.packageLibraryStyle = 'true';
    document.head.appendChild(link);
  }
  const componentHtml = component => `<li><div><strong>${esc(component.type)}</strong><span>${esc(component.componentId)} ${tr(`packageLibrary.${component.required ? 'required' : 'optional'}`, component.required ? 'required' : 'optional')}</span></div><div><span>v${esc(component.version || '?')} ${esc(component.region || '')}</span><code title="SHA-256 ${esc(component.sha256)}">${esc(component.sha256)}</code></div></li>`;
  const recipeHtml = item => `<li><strong>${esc(item.label || item.recipeKey)}</strong><span>v${esc(item.version)} ${esc(item.state)} ${esc(item.recipeSha256.slice(0, 12))}...</span></li>`;
  function setHtml(set) {
    const recipes = set.recipes.length ? set.recipes.map(recipeHtml).join('') : `<li class="package-library-empty">${esc(tr('packageLibrary.noRecipes', 'No recipes yet'))}</li>`;
    return `<article class="package-library-set"><header><div><span>${esc(set.title.externalTitleId)}</span><h3>${esc(set.title.name)}</h3></div><div><strong>${esc(set.label || set.setKey)}</strong><small>${esc(set.platform)} ${esc(set.region || '')} ${esc(set.confidence)} ${esc(set.source)}</small></div></header><div class="package-library-columns"><section><h4>${esc(tr('packageLibrary.components', 'Components'))} (${set.components.length})</h4><ul class="package-component-list">${set.components.map(componentHtml).join('')}</ul></section><section><h4>${esc(tr('packageLibrary.recipes', 'Recipes'))} (${set.recipes.length})</h4><ul class="package-recipe-list">${recipes}</ul></section></div></article>`;
  }
  function ensureRouterCard() {
    let target = document.getElementById('package-installer-router');
    if (target) return target;
    const content = document.getElementById('package-library-content');
    if (!content) return null;
    target = document.createElement('section');
    target.id = 'package-installer-router';
    target.className = 'card package-library-router';
    target.setAttribute('aria-live', 'polite');
    content.before(target);
    return target;
  }
  function renderInstallerRouter() {
    const target = ensureRouterCard();
    if (!target) return;
    if (!installerPlan) {
      target.innerHTML = '<strong>' + esc(tr('packageLibrary.installerRouter', 'Installer routing')) + '</strong><span>' + esc(tr('packageLibrary.installerRouterUnavailable', 'Installer capability data is not available in this runtime.')) + '</span>';
      return;
    }
    const providers = installerPlan.providers || [];
    const selected = providers.find(item => item.id === installerPlan.selectedProvider);
    target.innerHTML = '<div><strong>' + esc(tr('packageLibrary.installerRouter', 'Installer routing')) + '</strong><span>'
      + (selected ? esc(tr('packageLibrary.installerSelected', 'Verified provider')) + ': ' + esc(selected.id) : esc(tr('packageLibrary.installerBlocked', 'No verified mutation-capable PS5 installer is currently available.')))
      + '</span></div><div class="package-library-router-providers">'
      + providers.map(item => '<span class="badge ' + (item.id === installerPlan.selectedProvider ? 'badge-green' : item.available ? 'badge-yellow' : 'badge-gray') + '">' + esc(item.id) + (item.version ? ' · ' + esc(item.version) : '') + '</span>').join('')
      + '</div><small>' + esc(tr('packageLibrary.installerSafety', 'Automatic fallback is disabled; accepted is never treated as installed and every mutation still requires post-scan verification.')) + '</small>';
  }
  function render() {
    const host = document.getElementById('package-library-content');
    if (!host) return;
    const query = document.getElementById('package-library-search')?.value.trim().toLowerCase();
    const sets = catalog.sets.filter(set => workspaceTitle
      ? set.title.externalTitleId === workspaceTitle.gameId && (workspaceTitle.titlePk == null || Number(set.title.id) === Number(workspaceTitle.titlePk))
      : !query || JSON.stringify(set).toLowerCase().includes(query));
    host.innerHTML = sets.length ? `<div class="package-library-list">${sets.map(setHtml).join('')}</div>` : `<div class="operations-empty"><strong>${esc(tr('packageLibrary.empty', 'No package sets match'))}</strong><span>${esc(tr('packageLibrary.emptyDetail', 'Import or adjust the search. Package inventory never implies installation.'))}</span></div>`;
    const stats = document.getElementById('package-library-stats');
    if (stats) stats.textContent = [['titles', 'titles'], ['sets', 'sets'], ['components', 'componentsLower'], ['recipes', 'recipesLower']].map(([field, key]) => `${catalog.stats[field] || 0} ${tr(`packageLibrary.${key}`, field)}`).join(' / ');
    renderInstallerRouter();
  }
  window.loadPackages = async () => {
    const search = document.getElementById('package-library-search');
    const context = consumeGameWorkspaceContext('packages', { detail: true });
    if (search && (context || workspaceTitle)) search.value = context?.gameId || '';
    workspaceTitle = context;
    const [catalogResult, routerResult] = await Promise.all([
      window.pork.packageCatalog(),
      typeof window.pork.packageInstallerPlan === 'function' ? window.pork.packageInstallerPlan({ platform: 'PS5' }).catch(() => null) : Promise.resolve(null),
    ]);
    catalog = catalogResult;
    installerPlan = routerResult;
    render();
  };
  document.getElementById('package-library-search')?.addEventListener('input', () => { workspaceTitle = null; render(); });
})();

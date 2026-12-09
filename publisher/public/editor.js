(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var saved, csrf, catalog = [], pending, busy = false, timer, polls = 0;
  var money = function (cents) { return '$' + (cents / 100).toFixed(2); };
  function status(message, error) { $('status').textContent = message; $('status').className = error ? 'error' : ''; }
  function remember(commit) { try { if (commit) sessionStorage.setItem('kona-publishing', commit); else sessionStorage.removeItem('kona-publishing'); } catch (_) {} }
  async function api(path, options) {
    options = options || {}; options.credentials = 'same-origin';
    options.headers = Object.assign({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf || '' }, options.headers || {});
    var response = await fetch(path, options);
    var result = response.status === 204 ? {} : await response.json();
    if (!response.ok) {
      if (response.status === 401) { $('login').hidden = false; $('editor').hidden = true; $('confirmation').hidden = true; }
      throw new Error(result.error || 'The request could not be completed.');
    }
    return result;
  }
  function values() {
    var result = {};
    catalog.forEach(function (item) {
      var input = $('price-' + item.id), raw = input.value.trim();
      if (!/^\d{1,5}(\.\d{1,2})?$/.test(raw)) throw new Error('Enter a valid price for ' + item.label + '.');
      var parts = raw.split('.');
      var cents = Number(parts[0]) * 100 + Number(((parts[1] || '') + '00').slice(0, 2));
      if (cents > 1000000) throw new Error('Prices cannot exceed $10,000.');
      result[item.id] = cents;
    });
    if (result['regulator-parts-low'] > result['regulator-parts-high']) throw new Error('The minimum parts price cannot exceed the maximum.');
    return result;
  }
  function dirty() { return saved && catalog.some(function (item) { return $('price-' + item.id).value !== (saved.prices[item.id] / 100).toFixed(2); }); }
  function render() {
    $('groups').textContent = ''; var section;
    catalog.forEach(function (item) {
      if (!section || section.dataset.section !== item.section) {
        section = document.createElement('section'); section.className = 'price-group'; section.dataset.section = item.section;
        var heading = document.createElement('h2'); heading.textContent = item.section; section.appendChild(heading); $('groups').appendChild(section);
      }
      var row = document.createElement('div'); row.className = 'price-row';
      var label = document.createElement('label'); label.htmlFor = 'price-' + item.id; label.textContent = item.label;
      if (item.qualifier) { var note = document.createElement('small'); note.textContent = item.qualifier; label.appendChild(note); }
      var amount = document.createElement('div'); amount.className = 'amount';
      var dollar = document.createElement('span'); dollar.textContent = '$'; dollar.setAttribute('aria-hidden','true');
      var input = document.createElement('input'); input.id = label.htmlFor; input.type = 'text'; input.inputMode = 'decimal'; input.required = true;
      input.pattern = '[0-9]{1,5}(\\.[0-9]{1,2})?'; input.maxLength = 8; input.value = (saved.prices[item.id] / 100).toFixed(2); input.setAttribute('aria-label', item.label + ', US dollars');
      amount.appendChild(dollar); amount.appendChild(input); row.appendChild(label); row.appendChild(amount); section.appendChild(row);
    });
    $('editor').hidden = false; $('confirmation').hidden = true; $('fields').disabled = false; $('review').disabled = false; $('reload').disabled = false; $('count').textContent = 'No changes';
  }
  async function load() {
    var data = await api('/api/prices'); saved = { sha: data.sha, prices: data.prices }; catalog = data.catalog; render(); status('Prices loaded. Make your changes below.');
  }
  $('editor').addEventListener('input', function () {
    try { var current = values(); var count = catalog.filter(function (item) { return current[item.id] !== saved.prices[item.id]; }).length; $('count').textContent = count ? count + ' changed price' + (count === 1 ? '' : 's') : 'No changes'; } catch (_) { $('count').textContent = 'Check the entered amounts'; }
  });
  $('editor').addEventListener('submit', function (event) {
    event.preventDefault(); if (busy) return;
    try {
      pending = values(); var changed = catalog.filter(function (item) { return pending[item.id] !== saved.prices[item.id]; });
      if (!changed.length) { status('There are no changes to publish.'); return; }
      $('changes').textContent = '';
      changed.forEach(function (item) { var li = document.createElement('li'); li.textContent = item.label + ': ' + money(saved.prices[item.id]) + ' → ' + money(pending[item.id]); $('changes').appendChild(li); });
      $('confirmation').hidden = false; $('fields').disabled = true; $('review').disabled = true; $('reload').disabled = true; $('publish').disabled = false; $('back').disabled = false; $('confirmation').focus();
      status('Review the changes below before publishing.');
    } catch (error) { status(error.message, true); }
  });
  $('back').addEventListener('click', function () { if (busy) return; $('confirmation').hidden = true; $('fields').disabled = false; $('review').disabled = false; $('reload').disabled = false; $('review').focus(); status('Continue editing, then review your changes.'); });
  $('reload').addEventListener('click', async function () {
    if (busy || (dirty() && !window.confirm('Discard your unsaved edits and reload saved prices?'))) return;
    try { await load(); } catch (error) { status(error.message, true); }
  });
  async function checkDeployment(commit) {
    clearTimeout(timer); $('progress').hidden = false; $('check').disabled = true;
    $('check').textContent = 'Checking…'; $('deployment').textContent = 'Checking the website’s publishing status…';
    try {
      var result = await api('/api/status?commit=' + encodeURIComponent(commit));
      if (result.state === 'published') { $('deployment').textContent = 'Published successfully. The website has been updated.'; remember(null); $('check').hidden = true; }
      else if (result.state === 'failed') { $('deployment').textContent = 'Prices were saved, but this website deployment did not finish successfully (' + result.conclusion + '). Contact Paul to check the deployment. Do not submit the prices again.'; $('check').hidden = false; }
      else {
        $('deployment').textContent = polls < 120 ? 'Prices are saved. Waiting for the website to finish publishing…' : 'Prices are saved, but publishing is taking longer than expected. Check again later or contact Paul.';
        $('deployment').textContent += ' Last checked at ' + new Date().toLocaleTimeString() + '.';
        $('check').hidden = false;
        if (polls++ < 120) timer = setTimeout(function () { checkDeployment(commit); }, 5000);
      }
    } catch (error) { $('deployment').textContent = 'Prices were saved. Publishing status is unavailable: ' + error.message; }
    $('check').textContent = 'Check publishing status'; $('check').disabled = false; $('check').onclick = function () { polls = 0; checkDeployment(commit); };
  }
  $('publish').addEventListener('click', async function () {
    if (busy) return; busy = true; $('publish').disabled = true; $('back').disabled = true; $('logout').disabled = true;
    status('Saving your reviewed prices…');
    try {
      var result = await api('/api/prices', { method: 'POST', body: JSON.stringify({ sha: saved.sha, prices: pending }) });
      saved = { sha: result.sha, prices: result.prices }; remember(result.commit); render(); status('Prices saved. See publishing status below.');
      polls = 0; $('check').hidden = false; checkDeployment(result.commit); $('progress').focus();
    } catch (error) {
      status(error.message + ' Reload saved prices before trying again.', true);
      $('confirmation').hidden = true; $('reload').disabled = false;
      // Keep edits visible, but require a fresh read after a conflict or uncertain network result.
    } finally { busy = false; $('logout').disabled = false; }
  });
  $('logout').addEventListener('click', async function () {
    if (busy || (dirty() && !window.confirm('Sign out and discard your unsaved edits?'))) return;
    try { await api('/auth/logout', { method: 'POST' }); window.location.replace('/'); } catch (error) { status(error.message, true); }
  });
  window.addEventListener('beforeunload', function (event) { if (busy || dirty()) { event.preventDefault(); event.returnValue = ''; } });
  (async function () {
    try {
      var user = await api('/api/session'); csrf = user.csrf; $('email').textContent = user.email; $('account').hidden = false;
      await load(); var commit; try { commit = sessionStorage.getItem('kona-publishing'); } catch (_) {}
      if (commit && /^[a-f0-9]{40}$/.test(commit)) checkDeployment(commit);
    } catch (error) { status(error.message, true); }
  })();
})();

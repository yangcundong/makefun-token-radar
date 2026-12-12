// Sweep-7 dashboard. Everything renders from window.RADAR (data.js, written by
// main.ts from the same board as board.json), so the page and the gate's board
// can never disagree. No network, no framework: filter, sort, detail, sandbox.
(function () {
  'use strict';
  var R = window.RADAR;
  var rows = R.rows.slice();
  var maxValue = rows[0].implied_value_usd;
  var selected = rows[0].slug;
  var els = {};
  ['lede', 'kpis', 'model-strip', 'q', 'cat', 'chain', 'verdict', 'sort', 'watchonly',
   'count', 'rows', 'detail', 'odds-panel', 'live-panel', 'sandbox-panel', 'colophon']
    .forEach(function (id) { els[id] = document.getElementById(id); });

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'k';
    return '$' + n;
  }
  function pct(n) { return Math.round(n * 100) + '%'; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ageLabel(days) {
    if (days === null) return 'unknown';
    if (days < 365) return Math.max(1, Math.round(days / 30)) + ' mo';
    return (days / 365).toFixed(1) + ' yr';
  }

  var farmCount = rows.filter(function (r) { return r.verdict === 'FARM'; }).length;
  els.lede.textContent =
    'Pricing all ' + R.board_size + ' protocols that record no token (watchlist of ' + R.watchlist_size +
    ' included), from ' + R.comparables + ' live-token comparables in the sealed DefiLlama snapshot of ' + R.as_of + '.';
  els.kpis.innerHTML = [
    [R.board_size, 'pre-token protocols ranked'],
    [R.watchlist_size + ' / ' + R.watchlist_size, 'watchlist covered'],
    [farmCount, 'FARM verdicts'],
    [money(rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0)), 'total implied value'],
  ].map(function (k) { return '<div class="kpi"><b>' + k[0] + '</b><span>' + k[1] + '</span></div>'; }).join('');

  els['model-strip'].innerHTML =
    '<div><div class="formula">implied = exp(' + R.curve.intercept + ' + ' + R.curve.slope +
    ' x log TVL + category effect) x momentum x breadth x launch odds</div>' +
    '<p>The curve is fitted on live-token protocols, so value per TVL dollar falls as protocols grow. ' +
    'Category residuals are shrunk by sample size, momentum is the 7-day TVL change (capped), breadth counts chains, ' +
    'and launch odds are the empirical cohort rate for this age and category. No name is hard-coded.</p></div>' +
    '<div class="valid"><b>' + R.validation.medianFactorError + 'x</b><span>median holdout error, ' +
    R.validation.withinThreeX + '% within 3x (n=' + R.validation.holdout + ')</span></div>';

  function fillSelect(el, values, label) {
    el.innerHTML = '<option value="">' + label + '</option>' + values.map(function (v) {
      return '<option value="' + esc(v) + '">' + esc(v) + '</option>';
    }).join('');
  }
  fillSelect(els.cat, R.categories, 'All categories');
  fillSelect(els.chain, R.chains, 'All chains');

  function visible() {
    var q = els.q.value.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (els.cat.value && (r.category || 'Uncategorised') !== els.cat.value) return false;
      if (els.chain.value && r.chains.indexOf(els.chain.value) === -1) return false;
      if (els.verdict.value && r.verdict !== els.verdict.value) return false;
      if (els.watchonly.checked && !r.on_watchlist) return false;
      if (q) {
        var hay = (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    var key = els.sort.value;
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      odds: function (a, b) { return b.launch_odds - a.launch_odds; },
      growth: function (a, b) { return (b.change_7d || -999) - (a.change_7d || -999); },
      perhour: function (a, b) { return b.expected_per_hour_usd - a.expected_per_hour_usd; },
    }[key];
    return list.sort(by);
  }

  function renderBoard() {
    var list = visible();
    els.count.textContent = list.length + ' of ' + rows.length + ' shown';
    els.rows.innerHTML = list.slice(0, 60).map(function (r) {
      var growth = r.change_7d === null ? '<span class="psub">n/a</span>'
        : '<span class="' + (r.change_7d >= 0 ? 'up' : 'down') + '">' +
          (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%</span>';
      var width = Math.max(2, Math.round((Math.log(r.implied_value_usd) / Math.log(maxValue)) * 100));
      return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selected ? ' class="selected"' : '') + '>' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
          (r.on_watchlist ? '<span class="watch">WATCHLIST</span>' : '') +
          '<div class="psub">' + esc(r.chains.slice(0, 3).join(' · ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></td>' +
        '<td>' + esc(r.category || 'Uncategorised') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + growth + '</td>' +
        '<td class="num">' + ageLabel(r.age_days) + '</td>' +
        '<td class="num">' + pct(r.launch_odds) + '</td>' +
        '<td class="num value-cell"><span class="value-num">' + money(r.implied_value_usd) + '</span>' +
          '<div class="bar"><i style="width:' + width + '%"></i></div></td>' +
        '<td><span class="chip ' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    }).join('') || '<tr><td colspan="9">No protocol matches those filters.</td></tr>';
    Array.prototype.forEach.call(els.rows.querySelectorAll('tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug'), true); });
    });
  }

  function renderDetail() {
    var r = rows.filter(function (x) { return x.slug === selected; })[0] || rows[0];
    var effect = r.model.category_effect;
    els.detail.innerHTML =
      '<p class="kicker">RANK #' + r.rank + ' · CONFIDENCE ' + r.confidence + '</p>' +
      '<h2>' + esc(r.name) + '</h2>' +
      '<p class="sub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) +
      (r.on_watchlist ? ' · on the house watchlist' : ' · below the watchlist floor, found by the sweep') + '</p>' +
      '<div class="big-label">Risk-adjusted implied value</div>' +
      '<div class="big-value">' + money(r.implied_value_usd) + '</div>' +
      '<span class="chip ' + r.verdict + '">' + r.verdict + '</span>' +
      '<div class="breakdown">' +
      '<div><span>TVL (snapshot)</span><b>' + money(r.tvl_usd) + '</b></div>' +
      '<div><span>Curve value at this TVL</span><b>' + money(r.model.curve_value_usd) + '</b></div>' +
      '<div><span>Category effect (' + r.model.category_comps + ' comparables)</span><b>' +
        (effect >= 0 ? '+' : '') + effect.toFixed(2) + ' log</b></div>' +
      '<div><span>Momentum x breadth</span><b>' + r.model.momentum_multiplier.toFixed(2) +
        ' x ' + r.model.breadth_multiplier.toFixed(2) + '</b></div>' +
      '<div><span>Gross implied value</span><b>' + money(r.gross_value_usd) + '</b></div>' +
      '<div><span>Launch odds (age ' + ageLabel(r.age_days) + ')</span><b>' + pct(r.launch_odds) + '</b></div>' +
      '<div><span>Expected per farm hour (' + r.farm_hours + 'h plan)</span><b>' +
        money(r.expected_per_hour_usd) + '/h</b></div>' +
      '</div>' +
      '<h3>Farm plan</h3><ol class="farm">' +
      r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
  }

  function select(slug, push) {
    selected = slug;
    renderBoard();
    renderDetail();
    if (push && window.history && history.replaceState) {
      history.replaceState(null, '', '#detail=' + slug);
    }
  }

  els['odds-panel'].innerHTML = '<h3>Launch odds are a cohort rate</h3>' +
    '<p>Share of dated, non-derivative protocols (' + R.cohort + ' in the snapshot) that already record a token, ' +
    'by how long DefiLlama has tracked them. Older without a token does not mean never: it means the cohort usually has.</p>' +
    R.odds_by_bucket.map(function (b) {
      return '<div class="odds-row"><span>' + esc(b.label) + '</span>' +
        '<div class="bar"><i style="width:' + Math.round(b.rate * 100) + '%"></i></div>' +
        '<b>' + pct(b.rate) + '</b></div>';
    }).join('');

  els['live-panel'].innerHTML = '<h3>Already trading: the pricing set</h3>' +
    '<p>Live-token protocols are never ranked here; they are the comparables the curve is fitted on. ' +
    'Market cap per TVL dollar varies by orders of magnitude, which is why a flat multiple would lie.</p>' +
    R.live.slice(0, 8).map(function (p) {
      return '<div class="live-row"><span>' + esc(p.name) + ' · ' + esc(p.category || '') + '</span>' +
        '<b>' + money(p.mcap_usd) + ' · ' + p.multiple.toFixed(2) + 'x TVL</b></div>';
    }).join('');

  els['sandbox-panel'].innerHTML = '<h3>Model sandbox</h3>' +
    '<p>Re-price the top of the board live. Momentum weight and the odds discount are the two judgement calls; ' +
    'the curve itself is fitted, not chosen.</p><div class="sandbox">' +
    '<label>Momentum weight <span class="out" id="sb-mom-out">0.35</span></label>' +
    '<input id="sb-mom" type="range" min="0" max="100" value="35">' +
    '<label>Launch-odds discount <span class="out" id="sb-odds-out">100%</span></label>' +
    '<input id="sb-odds" type="range" min="0" max="100" value="100">' +
    '<p id="sb-result" style="margin-top:12px"></p></div>';

  function sandbox() {
    var weight = Number(document.getElementById('sb-mom').value) / 100;
    var discount = Number(document.getElementById('sb-odds').value) / 100;
    document.getElementById('sb-mom-out').textContent = weight.toFixed(2);
    document.getElementById('sb-odds-out').textContent = Math.round(discount * 100) + '%';
    var repriced = rows.map(function (r) {
      var momentum = r.change_7d === null ? 1
        : 1 + (Math.max(-40, Math.min(60, r.change_7d)) / 100) * weight;
      var odds = 1 - (1 - r.launch_odds) * discount;
      return { name: r.name, value: r.model.curve_value_usd * momentum * r.model.breadth_multiplier * odds };
    }).sort(function (a, b) { return b.value - a.value; }).slice(0, 5);
    document.getElementById('sb-result').innerHTML = 'Top 5 under these settings: ' +
      repriced.map(function (r, i) { return (i + 1) + '. ' + esc(r.name) + ' ' + money(Math.round(r.value)); }).join(' · ');
  }
  document.getElementById('sb-mom').addEventListener('input', sandbox);
  document.getElementById('sb-odds').addEventListener('input', sandbox);
  sandbox();

  els.colophon.textContent =
    'Source: ' + R.source + '. Universe ' + R.universe + ' protocols at or above $5M TVL; board floor $' +
    (R.floor_usd / 1e6) + 'M watchlist is covered in full and the sweep ranks below it too. ' +
    'A protocol here records no token in DefiLlama; that is not proof it has none. ' +
    'Farming can lose money: positions, gas and time are real costs, airdrops are never owed. Model ' + R.model_version + '.';

  ['q', 'cat', 'chain', 'verdict', 'sort', 'watchonly'].forEach(function (id) {
    els[id].addEventListener('input', renderBoard);
    els[id].addEventListener('change', renderBoard);
  });

  // Deep links double as the screenshot states: #detail=<slug>, #category=<name>.
  var hash = window.location.hash || '';
  var detailMatch = hash.match(/detail=([a-z0-9-]+)/i);
  var categoryMatch = hash.match(/category=([^&]+)/i);
  if (categoryMatch) {
    var wanted = decodeURIComponent(categoryMatch[1]);
    if (R.categories.indexOf(wanted) !== -1) els.cat.value = wanted;
  }
  if (detailMatch && rows.some(function (r) { return r.slug === detailMatch[1]; })) {
    selected = detailMatch[1];
  }
  renderBoard();
  renderDetail();
})();

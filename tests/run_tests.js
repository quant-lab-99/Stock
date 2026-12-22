/* ============================================================================
 * tests/run_tests.js — 저장소 내장 무의존성 회귀·정합성 검증 스위트 (CI Gate)
 * 실행: node tests/run_tests.js
 * ========================================================================== */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');

function makeEnv({ withIndexedDB = false, idbThrow = false, fetchImpl = null, skip = [] } = {}) {
  const docEls = new Map();
  const toasts = [];
  let lastCsv = null;
  let lastChartCfg = null;
  const makeEl = (id) => ({
    id, value: '', checked: false, disabled: false, innerHTML: '', textContent: '',
    className: '',
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, force) {
        if (force === undefined) this._s.has(c) ? this._s.delete(c) : this._s.add(c);
        else force ? this._s.add(c) : this._s.delete(c);
      },
      contains(c) { return this._s.has(c); }
    },
    style: {}, dataset: {}, children: [],
    addEventListener() {}, removeEventListener() {}, querySelectorAll() { return []; },
    appendChild() {}, append() {}, remove() {}, click() {}, setAttribute() {},
    getContext() { return {}; }
  });
  class MockChart {
    constructor(_, cfg) { lastChartCfg = cfg; }
    destroy() {}
  }
  const sandbox = {
    console, Math, Date, Intl, Number, String, Array, Object, RegExp, JSON, Error,
    Map, Set, Promise, Float64Array, Int32Array, Uint32Array, Uint8Array,
    isFinite, isNaN, parseFloat, parseInt, setTimeout, clearTimeout,
    AbortController,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    Blob: class { constructor(parts) { this.parts = parts; } },
    Chart: MockChart,
    document: {
      getElementById(id) { if (!docEls.has(id)) docEls.set(id, makeEl(id)); return docEls.get(id); },
      querySelectorAll() { return []; },
      createElement(tag) { return makeEl(tag); },
      createDocumentFragment() { return makeEl('fragment'); },
      body: { appendChild() {} },
      addEventListener() {}
    },
    window: {}, self: {}
  };
  if (fetchImpl) sandbox.fetch = fetchImpl;
  if (withIndexedDB) {
    sandbox.indexedDB = {
      open() {
        if (idbThrow) {
          const err = new Error('SecurityError');
          err.name = 'SecurityError';
          throw err;
        }
        const req = { onupgradeneeded: null, onsuccess: null, onerror: null };
        setTimeout(() => req.onsuccess && req.onsuccess({ target: { result: { objectStoreNames: { contains: () => true } } } }), 0);
        return req;
      }
    };
  }
  sandbox.globalThis = sandbox; sandbox.window = sandbox; sandbox.self = sandbox;
  sandbox.window.addEventListener = () => {};
  const ctx = vm.createContext(sandbox);
  for (const f of ['offline_market_db.js', 'quant_factor_db.js', 'fx_history_db.js', 'quant_engine.js', 'quant_ui.js']) {
    if (skip.includes(f)) continue;
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  const E = vm.runInContext(`({
    GLOBAL_QUANT_CONFIG, TICKER_UNIVERSE, FACTOR_MODELS, INDEX_DIVIDEND_YIELD,
    QuantUtils, HistoricalInterestRates, QuantDataCache, MarketDataFetcher,
    YahooFinanceFetcher, DataPipeline, CalendarBuilder, MultiFactorSynthesisEngine,
    PortfolioSimulator, BacktestRunner, MonteCarloEngine, QuantScoreEngine,
    PortfolioOptimizerEngine, MarketTimingEngine, XIRRSolver, ToastNotifier,
    UIController, MixStore, EMBEDDED_OFFLINE_MARKET_DB, QUANT_FACTOR_DB, PriceSeriesNormalizer, FxHistory
  })`, ctx);
  E.ToastNotifier.show = (msg, type) => { toasts.push({ msg, type }); };
  E.UIController.downloadCSV = (rows, fn) => { lastCsv = { rows, fn }; };
  return { E, sandbox, getEl: (id) => sandbox.document.getElementById(id), toasts, getLastCsv: () => lastCsv, getLastChartCfg: () => lastChartCfg };
}

(async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const engSrc = fs.readFileSync(path.join(ROOT, 'quant_engine.js'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'quant_ui.js'), 'utf8');
  const pySrc = fs.readFileSync(path.join(ROOT, 'scripts/build_market_db.py'), 'utf8');
  const { E, getEl, toasts, getLastCsv, getLastChartCfg } = makeEnv();

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed++;
    console.log(`PASS [${passed}] ${name}`);
  };

  // 1. Core math & historical reference benchmarks
  await check('Core math, XIRR, formatKRW, csvCell, normalCDF/invNormalCDF & krSellTaxRate', async () => {
    assert.strictEqual(E.QuantUtils.formatKRW(99995000), '1억 원');
    assert.strictEqual(E.QuantUtils.formatKRW(-1e8), '-1억 원');
    assert.strictEqual(E.QuantUtils.csvCell('=SUM(A1)'), '"\'=SUM(A1)"');
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2018-12-20'), 0.0030);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2020-06-01'), 0.0025);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2022-06-01'), 0.0023);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2023-06-01'), 0.0020);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2024-06-01'), 0.0018);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2025-06-01'), 0.0015);
    assert.strictEqual(E.QuantUtils.krSellTaxRate('2026-06-01'), 0.0020);
    for (const p of [0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99]) {
      const z = E.QuantUtils.invNormalCDF(p);
      assert.ok(Math.abs(E.QuantUtils.normalCDF(z) - p) < 1e-5, `normal roundtrip failed for p=${p}`);
    }
    const xirr = E.XIRRSolver.compute([1000000], ['2020-01-01'], 1210000, '2021-12-31');
    assert.ok(Math.abs(xirr - 10) < 0.1, `expected XIRR ~10%, got ${xirr}`);
  });

  // 2. Leveraged ETF calibration sanity check
  await check('Leveraged ETF model calibration (QLD, TQQQ, GGLL, SQQQ < 0.5%p error)', async () => {
    const levKeys = ['QLD', 'TQQQ', 'GGLL', 'SQQQ'];
    const loaded = await E.DataPipeline.load(['QQQ', 'GOOGL', ...levKeys], 2005, 2026, { offlineOnly: true });
    const { dates } = E.CalendarBuilder.build(loaded.raw, ['QQQ', 'GOOGL', ...levKeys], '2005-01-01');
    const proc = E.MultiFactorSynthesisEngine.process(loaded.raw, dates);
    const getTR = (sym) => {
      const P = proc.prices[sym], D = proc.divs[sym], m = new Map();
      for (let i = 1; i < dates.length; i++) if (P[i - 1] > 0 && P[i] > 0) m.set(dates[i], (P[i] + D[i]) / P[i - 1] - 1);
      return m;
    };
    for (const lk of levKeys) {
      const cfg = E.TICKER_UNIVERSE[lk];
      const act = E.MarketDataFetcher.getOfflineFull(lk);
      const actDates = Array.from(act.priceMap.keys()).sort();
      const startCut = lk === 'GGLL' ? '2024-04-02' : actDates[0];
      const baseTR = getTR(cfg.base);
      const baseFee = E.TICKER_UNIVERSE[cfg.base]?.fee || 0;
      const ds = actDates.filter(d => d >= startCut && baseTR.has(d));
      let eqA = 1, eqM = 1, n = 0;
      for (let i = 1; i < ds.length; i++) {
        const ra = (act.priceMap.get(ds[i]) + (act.divMap.get(ds[i]) || 0)) / act.priceMap.get(ds[i - 1]) - 1;
        const rb = baseTR.get(ds[i]);
        const rfD = E.HistoricalInterestRates.rfDaily(ds[i]);
        const lev = cfg.leverage;
        const fin = lev > 0
          ? (lev - 1) * (rfD + cfg.swapSpread / 252)
          : -((Math.abs(lev) + 1) * rfD - Math.abs(lev) * cfg.swapSpread / 252);
        const rm = Math.max(-0.999, lev * rb - fin - (cfg.fee - lev * baseFee) / 252 - (cfg.trackingError || 0) / 252);
        eqA *= 1 + ra; eqM *= 1 + rm; n++;
      }
      const err = (Math.pow(eqM, 252 / n) - Math.pow(eqA, 252 / n)) * 100;
      assert.ok(Math.abs(err) < 0.5, `${lk} calibration drift ${err.toFixed(3)}%p`);
    }
  });

  // 3. W2: Year-end tax harvest settlement lead days (T+1 vs T+2/T+3)
  await check('W2: isTaxHarvestDay settlement cutoff (pre-2024 T+2, 2024+ T+1)', async () => {
    const loaded = await E.DataPipeline.load(['SPY'], 2022, 2025, { offlineOnly: true });
    const { dates } = E.CalendarBuilder.build(loaded.raw, ['SPY'], '2022-01-01');
    const proc = E.MultiFactorSynthesisEngine.process(loaded.raw, dates);
    const e = E.QuantUtils.lastIndexLE(dates, '2025-12-31');
    const ctx = E.BacktestRunner.buildContext(dates, proc, loaded.fx, 0, e);
    assert.ok(ctx.isTaxHarvestDay instanceof Uint8Array);
    for (const yr of ['2022', '2023', '2024', '2025']) {
      const idxs = [];
      for (let i = 0; i <= e; i++) if (dates[i].startsWith(yr)) idxs.push(i);
      const yEnd = idxs[idxs.length - 1];
      const expectedLead = Number(yr) >= 2024 ? 1 : 2;
      assert.strictEqual(ctx.isTaxHarvestDay[yEnd], 0, `${yr} harvest must NOT fire on final trading day`);
      assert.strictEqual(ctx.isTaxHarvestDay[yEnd - expectedLead], 1, `${yr} harvest expected at yEnd-${expectedLead}`);
    }
  });

  // 4. M1: Domestic online fee cap & historical sell tax
  await check('M1: Domestic KR fee cap (<=0.015%) & historical transaction tax', async () => {
    const loaded = await E.DataPipeline.load(['삼성전자'], 2018, 2026, { offlineOnly: true });
    const { dates } = E.CalendarBuilder.build(loaded.raw, ['삼성전자'], '2018-01-01');
    const proc = E.MultiFactorSynthesisEngine.process(loaded.raw, dates);
    const e2018 = E.QuantUtils.lastIndexLE(dates, '2018-12-31');
    const ctx18 = E.BacktestRunner.buildContext(dates, proc, loaded.fx, 0, e2018);
    const cfg = { investConfig: { mode: 'lumpSum', lumpSumKrw: 100_000_000, monthlyKrw: 0 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: false };
    const sim18 = E.PortfolioSimulator.run({ key: '삼성전자', name: '삼성전자', allocations: { '삼성전자': 100 }, rebalanceFreq: 'none', isMix: false }, ctx18, cfg, 0, e2018);
    // Buy fee 0.015% (15k) + dividend reinvest fee (tiny) + sell fee 0.015% + sell tax 0.30% (~0.33% of gross)
    const maxExpectedRate = 0.0040;
    assert.ok((sim18.feesPaid + sim18.taxesPaid) / Math.max(sim18.grossFinal, 100_000_000) < maxExpectedRate, `KR fee/tax too high (US 0.25% leak?): ${sim18.feesPaid}`);
    // #8: 증권거래세는 세금(taxesPaid)으로 집계, 수수료(feesPaid)에는 매매수수료만 (합계는 동일)
    assert.ok(sim18.taxesPaid / sim18.grossFinal > 0.0029, `2018 KR sell tax 0.30% not applied: ${sim18.taxesPaid / sim18.grossFinal}`);
    assert.ok(Math.abs(sim18.sellTaxKrw - sim18.taxesPaid) < 1, 'domestic stock: taxes must equal securities transaction tax only');
    assert.ok(sim18.feesPaid / sim18.grossFinal < 0.0005, `sell tax leaked into feesPaid: ${sim18.feesPaid / sim18.grossFinal}`);
  });

  // 5. C2: synthRatio / factorSynthRatio, 모델 추정 순위 분리, filter & CSV column
  await check('C2: synthRatio tracking, model-estimated rank separation, filter, notice & CSV columns', async () => {
    const loaded = await E.DataPipeline.load(['SPY', 'SPMO', 'VOO', 'QQQM'], 2000, 2026, { offlineOnly: true });
    const { dates, calendar } = E.CalendarBuilder.build(loaded.raw, ['SPY', 'SPMO', 'VOO', 'QQQM'], '2000-01-01');
    const proc = E.MultiFactorSynthesisEngine.process(loaded.raw, dates);
    const e = E.QuantUtils.lastIndexLE(dates, '2026-12-31');
    const ctx = E.BacktestRunner.buildContext(dates, proc, loaded.fx, 0, e);
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const specs = ['SPY', 'SPMO', 'VOO'].map(t => ({ key: t, name: t, allocations: { [t]: 100 }, rebalanceFreq: 'none', isMix: false }));
    const res = await E.BacktestRunner.runAll(specs, ctx, cfg, 324);
    assert.strictEqual(res.SPY.synthRatio, 0);
    assert.ok(res.SPMO.synthRatio > 0.5 && res.SPMO.factorSynthRatio > 0.5, `SPMO synthRatio=${res.SPMO.synthRatio}`);
    assert.ok(res.VOO.synthRatio > 0.3 && res.VOO.factorSynthRatio === 0, `VOO synthRatio=${res.VOO.synthRatio} factor=${res.VOO.factorSynthRatio}`);
    // 순위 분리: 지수 추종 백필(VOO)은 순위 대상, 팩터 회귀 백필이 5% 이상인 SPMO 는 분리
    assert.strictEqual(res.SPY.rankEligible, true);
    assert.strictEqual(res.VOO.rankEligible, true, 'index-tracking backfill must stay rankable');
    assert.strictEqual(res.SPMO.rankEligible, false, 'factor backfill >= 5% must be separated from ranking');
    assert.ok(res.SPMO.synthByMethod.factor > 0.5 && !res.VOO.synthByMethod.factor);
    E.UIController.currentResults = res;
    E.UIController.currentDates = dates.slice(0, e + 1);
    E.UIController.sortField = 'score'; E.UIController.sortOrder = 'desc';
    E.UIController.renderSummaryTableBody(res);
    const fullBody = getEl('summaryTableBody').innerHTML;
    const divIdx = fullBody.indexOf('모델 추정 포함 (순위 비교 제외)');
    assert.ok(divIdx > 0, 'divider row missing');
    assert.ok(fullBody.indexOf('title="SPY"') < divIdx && fullBody.indexOf('title="VOO"') < divIdx && fullBody.indexOf('title="SPMO"') > divIdx,
      'model-estimated SPMO must be listed below real-data strategies regardless of score');
    const ns = [];
    E.UIController.collectNotices(ns, { loaded, processed: proc, ctx, strategyAssets: ['SPY', 'SPMO', 'VOO'], calendar, config: cfg, s: 0, e, results: res });
    const sepNotice = ns.find(n => n.text.includes('[순위 분리]'));
    assert.ok(sepNotice && sepNotice.text.includes('SPMO') && !sepNotice.text.includes('VOO(') && sepNotice.text.includes('2015-11'), sepNotice && sepNotice.text);
    assert.ok(E.UIController.synthScoreNote(res.SPMO).includes('순위를 매기지 않았습니다'));
    E.UIController.currentConfig = cfg;
    E.UIController.toggleSyntheticFilter(true);
    const tbody = getEl('summaryTableBody').innerHTML;
    assert.ok(tbody.includes('SPY') && !tbody.includes('title="SPMO"') && !tbody.includes('title="VOO"') && !tbody.includes('순위 비교 제외'));
    // #5: 필터는 상위 카드·FF 표·차트·CSV 에도 같이 적용
    const cardsF = getEl('summaryCards').innerHTML, ffF = getEl('ffTableBody').innerHTML;
    assert.ok(cardsF.includes('title="SPY"') && !cardsF.includes('title="SPMO"') && !cardsF.includes('title="VOO"'), 'top cards ignore filter');
    assert.ok(ffF.includes('title="SPY"') && !ffF.includes('title="SPMO"') && !ffF.includes('title="VOO"'), 'FF table ignores filter');
    E.UIController.activeTab = 'portfolio';
    E.UIController.renderChart();
    const dsLabels = getLastChartCfg().data.datasets.map(d => d.label).join('|');
    assert.ok(dsLabels.includes('SPY') && !dsLabels.includes('SPMO') && !dsLabels.includes('VOO'), `chart ignores filter: ${dsLabels}`);
    E.UIController.exportResultsToCSV();
    assert.strictEqual(JSON.stringify(getLastCsv().rows.slice(1).map(r => r[0])), '["SPY"]', 'CSV ignores filter');
    E.UIController.toggleSyntheticFilter(false);
    assert.ok(getEl('summaryCards').innerHTML.includes('title="SPMO"'), 'cards must come back after clearing filter');
    E.UIController.exportResultsToCSV();
    const csvHead = getLastCsv().rows[0];
    assert.ok(csvHead.includes('합성비중(%)') && csvHead.includes('모델추정비중(%)') && csvHead.includes('순위대상'));
    const idxS = csvHead.indexOf('합성비중(%)');
    const spmoRow = getLastCsv().rows.find(r => r[0] === 'SPMO');
    const vooRow = getLastCsv().rows.find(r => r[0] === 'VOO');
    assert.ok(parseFloat(spmoRow[idxS]) > 50);
    assert.ok(String(spmoRow[csvHead.indexOf('순위대상')]).startsWith('N') && vooRow[csvHead.indexOf('순위대상')] === 'Y');
  });

  // 6. W1: Optimizer DSR & oosDegraded fields
  await check('W1: Optimizer Deflated Sharpe Ratio (dsrProb/nEff/oosDegraded)', async () => {
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const opt = await E.PortfolioOptimizerEngine.optimize({
      startMonth: '2016-01', endMonth: '2025-12', universeType: 'selected',
      selectedTickers: ['SPY', 'QQQ', 'SPMO', 'TLT', 'GLD'], rebalanceFreq: 'yearly',
      excludeSynthetic: false, config: cfg
    });
    assert.ok(!opt.error && opt.champions.bestScore);
    for (const c of Object.values(opt.champions)) {
      assert.ok(isFinite(c.dsrProb) && c.dsrProb >= 0 && c.dsrProb <= 100);
      assert.ok(Number.isInteger(c.nEff) && c.nEff >= 10);
      assert.strictEqual(typeof c.oosDegraded, 'boolean');
      assert.strictEqual(typeof c.rankEligible, 'boolean');
      assert.ok(isFinite(c.modelShare));
      // #9: DSR 은 시행 간 실제 샤프 분산으로 SR0 산출, 샤프 최대 선발 외에는 참고값 표시
      assert.ok(c.dsrTrialSd > 0 && isFinite(c.dsrTrialSd), `trial Sharpe SD ${c.dsrTrialSd}`);
    }
    assert.strictEqual(opt.champions.maxSharpe.dsrBasis, 'sharpe_selection');
    for (const k of ['bestScore', 'minMDD', 'maxReturn']) assert.strictEqual(opt.champions[k].dsrBasis, 'reference');
    // #2: 학습 샤프가 음수일 때 비율 비교 부호 반전으로 '개선'을 '급락'으로 오탐하지 않아야 함
    const deg = (trS, trC, teS, teC) => E.PortfolioOptimizerEngine.isOosDegraded(trS, trC, { sharpe: teS, cagr: teC });
    assert.strictEqual(deg(-0.32, -2.0, -0.18, -1.7), false, 'train -0.32 → OOS -0.18 is an improvement');
    assert.strictEqual(deg(-0.20, -1.0, -0.40, 1.0), false, 'small further Sharpe drop under 0.3 with positive OOS CAGR is not degradation');
    assert.strictEqual(deg(-0.20, -1.0, -0.40, -2.0), true, 'negative OOS CAGR counts when OOS Sharpe also fell');
    assert.strictEqual(deg(-0.20, -1.0, -0.60, -3.0), true, 'drop of 0.4 from negative train Sharpe is degradation');
    assert.strictEqual(deg(0.80, 10.0, 0.30, 5.0), true, 'positive Sharpe halved');
    assert.strictEqual(deg(0.80, 10.0, 0.60, -1.0), true, 'positive-train CAGR turned negative');
    assert.strictEqual(deg(0.80, 10.0, 0.60, 4.0), false);
    assert.strictEqual(E.PortfolioOptimizerEngine.isOosDegraded(0.5, 5, null), false);
    // C2: 학습 구간이 SPMO 팩터 백필(상장 전)과 겹치면 챔피언은 실데이터 조합에서만 선발
    const opt2 = await E.PortfolioOptimizerEngine.optimize({
      startMonth: '2005-01', endMonth: '2014-12', universeType: 'selected',
      selectedTickers: ['SPY', 'QQQ', 'TLT', 'SPMO'], rebalanceFreq: 'yearly',
      excludeSynthetic: false, config: cfg
    });
    assert.ok(!opt2.error, opt2.error);
    assert.ok(opt2.modelExcluded > 0, 'model-estimated candidates should have been screened out of champion selection');
    assert.strictEqual(opt2.modelFallback, false);
    for (const c of Object.values(opt2.champions)) {
      assert.strictEqual(c.rankEligible, true);
      assert.ok(c.modelShare < 0.05, `champion model share ${c.modelShare}`);
    }
  });

  // 7. N1: 통계 보조함수 — scipy 1.16 참값과 대조
  await check('N1: t-distribution, Welch t-test, Spearman & mean CI match scipy reference values', async () => {
    const U = E.QuantUtils;
    const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) < tol, `${msg}: ${a} vs ${b}`);
    close(U.studentTCDF(2.0, 10), 0.9633059826146297, 1e-9, 't cdf');
    close(U.studentTCDF(-1.5, 3), 0.11529193262241141, 1e-9, 't cdf (neg)');
    close(U.studentTQuantile(0.975, 15), 2.131449545559323, 1e-7, 't ppf df=15');
    close(U.studentTQuantile(0.975, 1), 12.706204736432095, 1e-6, 't ppf df=1');
    const w = U.welchTTest([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]);
    close(w.t, -1.8973665961010275, 1e-9, 'welch t');
    close(w.df, 5.882352941176471, 1e-9, 'welch df');
    close(w.p, 0.10753119493062718, 1e-7, 'welch p');
    close(U.spearman([1, 2, 3, 4, 5], [5, 6, 7, 8, 7]), 0.8207826816681233, 1e-12, 'spearman (ties)');
    const m = U.meanCI([1, 2, 3, 4, 5]);
    close(m.lo, 1.0367568385224484, 1e-7, 'mean CI lo');
    close(m.hi, 4.963243161477552, 1e-7, 'mean CI hi');
  });

  // 8. N2: 타이밍 점수의 인과성(미래 데이터 미사용) — 합성 가격으로 전체/절단 계산 결과가 같아야 함
  await check('N2: MarketTiming score has no look-ahead (full vs truncated series identical)', async () => {
    let seed = 20261222;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
    const N = 1600, CUT = 1100;
    const mk = (vol, drift) => {
      const P = new Float64Array(N);
      P[0] = 100;
      for (let i = 1; i < N; i++) P[i] = P[i - 1] * Math.exp(drift + vol * gauss() + (i > 700 && i < 760 ? -0.012 : 0));
      return P;
    };
    const sp = mk(0.011, 0.0003), nq = mk(0.015, 0.0004);
    const MT = E.MarketTimingEngine;
    const S = MT.calcIndexIndicators(sp), Q = MT.calcIndexIndicators(nq);
    const St = MT.calcIndexIndicators(sp.slice(0, CUT)), Qt = MT.calcIndexIndicators(nq.slice(0, CUT));
    const stFull = { bearW: null, pillars: null }, stCut = { bearW: null, pillars: null };
    let maxDiff = 0, tiers = new Set();
    for (let i = 260; i < CUT; i++) {
      const a = MT.scoreAt(i, S, Q, stFull), b = MT.scoreAt(i, St, Qt, stCut);
      maxDiff = Math.max(maxDiff, Math.abs(a.score - b.score));
      tiers.add(a.tier.key);
    }
    assert.ok(maxDiff < 1e-9, `look-ahead detected: max score diff ${maxDiff}`);
    assert.ok(tiers.size >= 3, `synthetic path should exercise several tiers (got ${[...tiers]})`);
  });

  // 9. C1/N1/N2/M8: MarketTiming 구조 불변식 — 과거 성적(등급별 수익 순서)은 합격 조건으로 쓰지 않음
  await check('C1/N1/M8: MarketTiming structural invariants & independent-sample evidence (no in-sample outcome gate)', async () => {
    const td = await E.MarketTimingEngine.analyze({ offlineOnly: true });
    assert.strictEqual(td.available, true);
    assert.strictEqual(td.forwardReturnBasis, 'total_return');
    assert.ok(td.spanYears >= 40 && td.spanLabel.includes(String(td.spanYears)));
    assert.deepStrictEqual(td.tierStats.map(t => t.key), E.MarketTimingEngine.TIERS.map(t => t.key));
    assert.strictEqual(td.tierStats.reduce((a, t) => a + t.count, 0), td.totalDays);
    const LEVELS = new Set(['significant', 'weak', 'contradicted', 'reversed', 'baseline', 'insufficient']);
    // v18.4: 탐욕적 첫 진입 표집 대신 252거래일 격자(위상 252개 평균) + Hansen–Hodrick HAC + Holm 보정
    assert.strictEqual(td.evidence.method, 'grid252_phaseavg_hansen_hodrick');
    assert.strictEqual(td.evidence.multipleTesting, 'holm');
    for (const t of td.tierStats) {
      assert.ok(!('nonOverlapDates' in t), 'greedy first-entry sample dates must be gone');
      assert.ok(t.nonOverlapNEff > 0 && t.nonOverlapNEff <= t.count, `${t.key} nEff ${t.nonOverlapNEff}`);
      assert.ok(Math.abs(t.nonOverlapPhaseN - t.count / 252) < 1e-9);
      if (t.nonOverlapCI) assert.ok(t.nonOverlapCI[0] <= t.nonOverlap1y && t.nonOverlap1y <= t.nonOverlapCI[1]);
      assert.ok(LEVELS.has(t.evidence.level), t.evidence.level);
      if (t.vsRest) {
        assert.ok(t.vsRest.p >= 0 && t.vsRest.p <= 1 && t.vsRest.lo <= t.vsRest.diff && t.vsRest.diff <= t.vsRest.hi);
        assert.ok(['hansen_hodrick', 'newey_west'].includes(t.vsRest.kernel));
        assert.ok(Math.abs(t.vsRest.diff - (t.nonOverlap1y - t.rest1y)) < 1e-9);
        if (t.vsRest.pAdj !== undefined) assert.ok(t.vsRest.pAdj >= t.vsRest.p - 1e-12 && t.vsRest.pAdj <= 1 && t.vsRest.family === td.evidence.tiersTested);
      }
      if (t.evidence.level === 'significant') assert.ok(t.vsRest.pAdj < 0.05 && Math.sign(t.vsRest.diff) === t.expectDir);
    }
    const ev = td.evidence, ic = ev.ic;
    assert.ok(ic && ic.rho >= -1 && ic.rho <= 1 && ic.lo <= ic.rho && ic.rho <= ic.hi && ic.p >= 0 && ic.p <= 1);
    assert.ok(ic.nPerPhase >= 20 && ic.phases >= 200);
    assert.strictEqual(ev.supported, ic.lo > 0);
    // 신뢰구간과 p 값은 같은 Fisher z 통계량 — '구간이 0을 벗어남' ⇔ 'p < 0.05'
    assert.strictEqual(ic.p < 0.05, ic.lo > 0 || ic.hi < 0);
    assert.ok(ev.orderConcordant <= ev.orderPairs && ev.tiersSignificant <= ev.tiersTested);
    assert.ok(!td.current.reasons.some(r => r.includes('41년(1986~2025)')));
    // #7: 시대·전후반 라벨은 표본 끝 연도에서 동적으로 생성 ('20-25' 하드코딩 금지)
    const endYY = td.sampleEnd.slice(2, 4);
    assert.strictEqual(JSON.stringify(td.decadeLabels.slice(1, 3)), '["00-09","10-19"]');
    assert.strictEqual(td.decadeLabels[3], `20-${endYY}`);
    assert.strictEqual(td.halfLabels[1], `06-${endYY}`);
    assert.strictEqual(JSON.stringify(Object.keys(td.tierStats[0].decades)), JSON.stringify(td.decadeLabels));
    assert.ok(td.tierStats.every(t => Object.values(t.decades).reduce((a, d) => a + d.n, 0) === t.count && t.half1.n + t.half2.n === t.count));
    // C1: 등급 이름은 국면 설명, 행동 문구는 독립 표본 판정이 유의할 때만
    assert.ok(E.MarketTimingEngine.TIERS.every(t => !/추천|비추천|유리/.test(t.label + t.badge + t.action)), 'tier names must not be recommendations');
    const g = td.current.guidance;
    assert.ok(g && typeof g.text === 'string' && g.text.length > 10);
    const curStat = td.tierStats.find(t => t.key === td.current.tier.key);
    if (curStat.evidence.level !== 'significant') assert.ok(!g.text.includes('검토할 근거가 있습니다'), 'action wording shown without significant evidence');
    const MT = E.MarketTimingEngine, sb = MT.TIERS[0];
    assert.ok(MT.guidanceFor(sb, { evidence: { level: 'significant' } }).text.includes('검토할 근거가 있습니다'));
    assert.ok(MT.guidanceFor(sb, { evidence: { level: 'weak' } }).text.includes('통계적으로 구분되지 않았습니다'));
    assert.ok(MT.guidanceFor(sb, { evidence: { level: 'reversed' } }).text.includes('쓰지 마세요'));
    assert.ok(MT.guidanceFor(sb, { evidence: { level: 'insufficient' }, nonOverlapN: 3 }).text.includes('3개뿐'));
    // 참고 출력(합격 조건 아님): 데이터가 갱신되며 바뀌는 표본 내 성과는 로그로만 남긴다
    console.log(`      [info] IC ρ=${ic.rho.toFixed(3)} (95% ${ic.lo.toFixed(2)}~${ic.hi.toFixed(2)}) · 유의 등급 ${ev.tiersSignificant}/${ev.tiersTested} · ` +
      td.tierStats.map(t => `${t.key} 중첩 ${t.avg1y.toFixed(1)} / 격자 ${t.nonOverlap1y.toFixed(1)}(n≈${t.nonOverlapN}, p=${t.vsRest ? t.vsRest.p.toFixed(2) : '-'}${t.vsRest && t.vsRest.pAdj !== undefined ? '→' + t.vsRest.pAdj.toFixed(2) : ''})`).join(' · '));
  });

  // 10. M5 + M6: Symbol check, public proxy not cached, worker canonicalization & rate guard
  await check('M5/M6: Yahoo symbol validation, public proxy no-cache & Worker security', async () => {
    assert.throws(() => E.YahooFinanceFetcher._parse({
      chart: { result: [{ meta: { symbol: 'EVIL' }, timestamp: [1, 2, 3], indicators: { quote: [{ close: [10, 11, 12] }] } }] }
    }, 'SPY'), /symbol_mismatch/);
    // Public proxy must not persist into QuantDataCache
    let cacheWrites = 0;
    const fakePayload = { chart: { result: [{ meta: { symbol: 'FAKE' }, timestamp: [1704067200, 1704153600, 1704240000], indicators: { quote: [{ close: [10, 11, 12] }] } }] } };
    const envP = makeEnv({
      fetchImpl: async (u) => {
        if (u.includes('my-yahoo-proxy')) throw new Error('worker down');
        if (u.includes('allorigins.win')) return { ok: true, json: async () => fakePayload };
        throw new Error('blocked');
      }
    });
    envP.getEl('allowPublicProxy').checked = true;
    envP.E.QuantDataCache.set = async () => { cacheWrites++; };
    await envP.E.MarketDataFetcher.fetchChartData('FAKE', 2024, 2024, { offlineOnly: false });
    assert.strictEqual(cacheWrites, 0, 'Public proxy response must NOT be cached in IndexedDB');

    const workerMod = await import(pathToFileURL(path.join(ROOT, 'cloudflare-worker/yahoo-proxy.js')).href);
    const worker = workerMod.default;
    const origCaches = globalThis.caches;
    const origFetch = globalThis.fetch;
    const upstreamUrls = [];
    globalThis.caches = { default: { match: async () => null, put: async () => {} } };
    globalThis.fetch = async (u) => { upstreamUrls.push(u); return new Response('{"chart":{"result":[]}}', { status: 200 }); };
    const ORIGIN = 'https://quant-lab-99.github.io';
    const wReq = (target, origin = ORIGIN) => worker.fetch(new Request(`https://my-yahoo-proxy.wodyd9292.workers.dev/?url=${encodeURIComponent(target)}`, { headers: origin ? { Origin: origin } : {} }), {}, { waitUntil: (p) => p });
    assert.strictEqual((await wReq('https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&evil=999')).status, 200);
    assert.ok(!upstreamUrls[0].includes('evil='), `unknown param not stripped: ${upstreamUrls[0]}`);
    assert.strictEqual((await wReq('https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1m')).status, 400);
    assert.strictEqual((await wReq('https://query1.finance.yahoo.com/v8/finance/chart/SPY?period1=abc')).status, 400);
    assert.strictEqual((await wReq('https://query1.finance.yahoo.com/v8/finance/chart/SPY', '')).status, 403);
    globalThis.caches = origCaches;
    globalThis.fetch = origFetch;
  });

  // 11. W3 + #2 + #9 + #10 preservation
  await check('W3/#2/#9/#10: KRW RF, US+KR async notice, IDB sync-throw safety & fixed weights', async () => {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(E.QuantScoreEngine.WEIGHTS)), { w1: 0.25, w2: 0.25, w3: 0.20, w4: 0.15, w5: 0.15 });
    const lMix = await E.DataPipeline.load(['SPY', '삼성전자'], 2022, 2025, { offlineOnly: true });
    const cMix = E.CalendarBuilder.build(lMix.raw, ['SPY', '삼성전자'], '2022-01-01');
    const pMix = E.MultiFactorSynthesisEngine.process(lMix.raw, cMix.dates);
    const ctxMix = E.BacktestRunner.buildContext(cMix.dates, pMix, lMix.fx, 0, cMix.dates.length - 1);
    assert.strictEqual(ctxMix.rfCurrency, 'KRW');
    const ns = [];
    E.UIController.collectNotices(ns, { loaded: lMix, processed: pMix, ctx: ctxMix, strategyAssets: ['SPY', '삼성전자'], calendar: cMix.calendar, config: { taxEnabled: true, taxHarvest: true }, s: 0, e: cMix.dates.length - 1 });
    assert.ok(ns.some(n => n.text.includes('[시차·거래일 안내]')));
    assert.ok(ns.some(n => n.text.includes('[국내 비용 기준]')));
    assert.strictEqual(await E.QuantDataCache.openDB(), null);
    const envIdb = makeEnv({ withIndexedDB: true, idbThrow: true });
    let caught = false;
    try { await envIdb.E.QuantDataCache.openDB(); } catch { caught = true; }
    assert.strictEqual(caught, true);
    assert.strictEqual(envIdb.E.QuantDataCache.dbPromise, null);
  });

  // 12. Static DOM/HTML/CSP/Version integrity
  await check('Static HTML/JS/DB/CSP/Version integrity', async () => {
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    const jsIds = new Set([...(uiSrc + '\n' + engSrc).matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]));
    const dynIds = new Set([...uiSrc.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    assert.deepStrictEqual([...jsIds].filter(id => !htmlIds.has(id) && !dynIds.has(id)), []);
    const dataInfos = new Set([...html.matchAll(/data-info="([^"]+)"/g)].map(m => m[1]));
    const miBlock = uiSrc.match(/const METRIC_INFO = \{([\s\S]*?)\n\};/)[1];
    const miKeys = new Set([...miBlock.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)].map(m => m[1]));
    assert.deepStrictEqual([...dataInfos].filter(k => !miKeys.has(k)), []);
    assert.deepStrictEqual([...miKeys].filter(k => !dataInfos.has(k)), []);
    const idCounts = {};
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) idCounts[m[1]] = (idCounts[m[1]] || 0) + 1;
    assert.deepStrictEqual(Object.entries(idCounts).filter(([, c]) => c > 1), []);
    // #11: 인라인 on* 핸들러 제거 → data-on-* 선언형 위임, CSP script-src 에 'unsafe-inline' 없음
    assert.strictEqual([...html.matchAll(/\son[a-z]+\s*=/gi)].length, 0, 'inline event handler attributes remain in index.html');
    assert.ok(!/\son[a-z]+=\\?["']/.test(uiSrc), 'quant_ui.js must not generate inline event handlers');
    const actions = [...html.matchAll(/data-on-(?:click|change|key)="([^"]+)"/g)].flatMap(m => m[1].split(','));
    assert.ok(actions.length >= 60, `declarative actions ${actions.length}`);
    assert.deepStrictEqual([...new Set(actions)].filter(h => !uiSrc.includes(`static ${h}(`) && !uiSrc.includes(`static async ${h}(`)), []);
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
    const scriptSrc = csp.split(';').map(x => x.trim()).find(x => x.startsWith('script-src'));
    assert.ok(scriptSrc && !scriptSrc.includes("'unsafe-inline'") && !scriptSrc.includes("'unsafe-eval'"), scriptSrc);
    assert.ok(htmlIds.has('timingDecadeTh') && htmlIds.has('timingHalfTh') && !html.includes('20-25') && !html.includes('06-25'));
    const dbSyms = new Set(Object.keys(E.EMBEDDED_OFFLINE_MARKET_DB.prices));
    for (const [k] of Object.entries(E.TICKER_UNIVERSE)) {
      const sym = E.MarketDataFetcher.resolveSymbol(k);
      assert.ok(dbSyms.has(sym), `missing DB symbol ${sym} for ${k}`);
      assert.ok(pySrc.includes(`"${sym}"`), `missing py symbol ${sym}`);
    }
    assert.ok(html.includes('http-equiv="Content-Security-Policy"') && !html.includes('frame-ancestors'));
    const vers = [html, engSrc, uiSrc].flatMap(s => [...s.matchAll(/\bv(?:18|19)\.\d+/g)]).map(m => m[0]);
    assert.ok(vers.length >= 4 && vers.every(v => v === 'v19.2'), `inconsistent versions: ${vers}`);
  });

  // 13. v18.3 회귀: 청산 연도 절세, 현금흐름 기준 rf, 몬테카를로 세후 지점·제목, 배당 이상치, 휴장일, 강제 갱신
  await check('v18.3: final-year harvest guard, cash-flow rf, MC after-tax point, dividend outliers, holidays & force refresh', async () => {
    const spec = { key: 'SPY', name: 'SPY', allocations: { SPY: 100 }, rebalanceFreq: 'none', isMix: false };
    const ctxFor = async (keys, from, to) => {
      const l = await E.DataPipeline.load(keys, parseInt(from, 10), 2026, { offlineOnly: true });
      const c = E.CalendarBuilder.build(l.raw, keys, `${from}-01`);
      const pr = E.MultiFactorSynthesisEngine.process(l.raw, c.dates);
      const e = E.QuantUtils.lastIndexLE(c.dates, `${to}-31`);
      return { l, c, pr, e, ctx: E.BacktestRunner.buildContext(c.dates, pr, l.fx, 0, e) };
    };
    // #1: 최종 청산 연도에는 절세 매도·재매수를 하지 않음(수수료만 낭비) / 이전 연도 연말 절세는 유지
    const lump = { investConfig: { mode: 'lumpSum', lumpSumKrw: 100_000_000, monthlyKrw: 0 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true };
    const y25 = await ctxFor(['SPY'], '2025-01', '2025-12');
    const on1 = E.PortfolioSimulator.run(spec, y25.ctx, { ...lump, taxHarvest: true }, 0, y25.e);
    const off1 = E.PortfolioSimulator.run(spec, y25.ctx, { ...lump, taxHarvest: false }, 0, y25.e);
    assert.strictEqual(on1.finalVal, off1.finalVal, `final-year harvest must be a no-op (ON ${on1.finalVal} vs OFF ${off1.finalVal})`);
    const y24 = await ctxFor(['SPY'], '2024-01', '2025-12');
    const on2 = E.PortfolioSimulator.run(spec, y24.ctx, { ...lump, taxHarvest: true }, 0, y24.e);
    const off2 = E.PortfolioSimulator.run(spec, y24.ctx, { ...lump, taxHarvest: false }, 0, y24.e);
    assert.ok(on2.feesPaid > off2.feesPaid && on2.finalVal > off2.finalVal, 'year-end harvest before the final year must still run and help');

    // #3: ①축 초과수익 기준은 같은 입금 흐름의 원화 무위험 XIRR
    const dca = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const y85 = await ctxFor(['SPY'], '1985-01', '2026-11');
    const sim85 = E.PortfolioSimulator.run(spec, y85.ctx, dca, 0, y85.e);
    const r85 = E.BacktestRunner.analyzeSim(spec, sim85, y85.ctx, 0, y85.e, 503, { config: dca, skipMC: true, skipFF: true, skipRolling: true });
    assert.ok(isFinite(r85.rfXirr) && r85.rfXirr < r85.rfAnnPct - 0.5, `cash-flow rf ${r85.rfXirr} vs time-average rf ${r85.rfAnnPct}`);
    assert.strictEqual(r85.scoreBreakdown.rfBase, r85.rfXirr);
    const simL = E.PortfolioSimulator.run(spec, y85.ctx, { ...dca, investConfig: lump.investConfig }, 0, y85.e);
    const rL = E.BacktestRunner.analyzeSim(spec, simL, y85.ctx, 0, y85.e, 503, { config: dca, skipMC: true, skipFF: true, skipRolling: true });
    assert.ok(Math.abs(rL.rfXirr - rL.rfAnnPct) < 1.0, `lump-sum rf XIRR ${rL.rfXirr} should be close to time-average ${rL.rfAnnPct}`);

    // #4(b·c): 세후 모드 팬차트 끝 '세후 청산' 지점 = 점수·CSV 의 세후 P5/P50, 제목은 여러 줄
    const y16 = await ctxFor(['SPY'], '2016-01', '2025-12');
    const res16 = await E.BacktestRunner.runAll([spec], y16.ctx, dca, 120);
    const mc = res16.SPY.monteCarlo, fc = mc.fanChart;
    assert.ok(fc.afterTaxPoint && fc.labels[fc.labels.length - 1] === '세후 청산');
    assert.strictEqual(fc.p50[fc.p50.length - 1], mc.p50);
    assert.strictEqual(fc.p5[fc.p5.length - 1], mc.p5);
    assert.strictEqual(fc.actual[fc.actual.length - 1], res16.SPY.finalVal);
    assert.ok(fc.p50[fc.p50.length - 2] >= mc.p50, 'pre-tax path end must not be below after-tax value');
    E.UIController.currentResults = res16;
    E.UIController.currentDates = y16.c.dates.slice(0, y16.e + 1);
    E.UIController.hideSynthetic = false;
    E.UIController.selectedMcTicker = 'SPY';
    E.UIController.activeTab = 'montecarlo';
    E.UIController.renderChart();
    const title = getLastChartCfg().options.plugins.title.text;
    assert.ok(Array.isArray(title) && title.length >= 3 && title.every(t => t.length <= 90), JSON.stringify(title));
    // #1(MC): 절세 재매수는 harvestMask(달력 12월·청산 연도 이전)를 따름
    const pool = Array.from({ length: 60 }, (_, k) => 0.012 + 0.004 * Math.sin(k));
    const lcBase = { taxEnabled: true, wUS: 1, wKrSt: 0, fee: 0.0025, krFee: 0, krSellTax: 0, spread: 0.0005, usDivRateM: 0, usRebalStepFracM: 0 };
    const mcRun = (lc) => E.MonteCarloEngine.run(pool, { totalMonths: 36, iterations: 400, seed: 7, investConfig: { mode: 'dca', monthlyKrw: 3_000_000 }, liqConfig: lc });
    const noH = mcRun({ ...lcBase, taxHarvest: false });
    assert.strictEqual(mcRun({ ...lcBase, taxHarvest: true, harvestMask: new Uint8Array(36) }).p50, noH.p50, 'empty harvest mask must disable MC harvest');
    assert.ok(mcRun({ ...lcBase, taxHarvest: true }).p50 > noH.p50, 'MC harvest still applies without a mask');

    // #10: 직전 종가 대비 단일 배당 10% 이상 이상치 안내
    const hyn = E.PriceSeriesNormalizer.suspiciousDividends(E.MarketDataFetcher.getOfflineFull('000660.KS'), '2003-01-01', '2010-12-31', 0.10);
    assert.ok(hyn.some(x => x.date === '2003-12-29' && Math.abs(x.yieldPct - 13.4) < 0.2), JSON.stringify(hyn));
    assert.strictEqual(E.PriceSeriesNormalizer.suspiciousDividends(E.MarketDataFetcher.getOfflineFull('SPY'), '1993-01-01', '2026-12-31', 0.10).length, 0);
    const yH = await ctxFor(['SK하이닉스'], '2003-01', '2005-12');
    const nsH = [];
    E.UIController.collectNotices(nsH, { loaded: yH.l, processed: yH.pr, ctx: yH.ctx, strategyAssets: ['SK하이닉스'], calendar: yH.c.calendar, config: { taxEnabled: false }, s: 0, e: yH.e });
    assert.ok(nsH.some(n => n.text.includes('[배당 데이터 확인 필요]') && n.text.includes('2003-12-29')), 'dividend outlier notice missing');

    // #12: 거래소 휴장일을 거래일로 세지 않음
    const MDF0 = E.MarketDataFetcher;
    assert.deepStrictEqual(Array.from(MDF0.marketHolidays(2026, false)).map(String).sort(), ['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);
    for (const [yr, gf] of [[2024, '2024-03-29'], [2025, '2025-04-18'], [2027, '2027-03-26'], [2028, '2028-04-14']]) assert.ok(MDF0.marketHolidays(yr, false).has(gf), `Good Friday ${gf}`);
    assert.ok(MDF0.marketHolidays(2027, false).has('2027-12-24') && MDF0.marketHolidays(2027, false).has('2027-07-05'), 'observed Christmas/Independence Day');
    assert.ok(!MDF0.marketHolidays(2022, false).has('2021-12-31'), 'Saturday New Year is not observed on Friday');
    assert.strictEqual(MDF0.countTradingDaysBetween('SPY', '2026-12-24', '2026-12-28'), 1);
    assert.strictEqual(MDF0.countTradingDaysBetween('SPY', '2026-12-24', '2026-12-25'), 0, 'US holiday must not trigger a Yahoo fill');
    assert.strictEqual(MDF0.countTradingDaysBetween('005930.KS', '2026-12-30', '2027-01-04'), 1);

    // #6: 🔄 재분석(force)은 세션·IndexedDB 캐시를 건너뛰고, 실패하면 이전 보충분을 유지
    const envR = makeEnv();
    const MDF = envR.E.MarketDataFetcher;
    const off = MDF.getOfflineFull('SPY');
    const offDates = Array.from(off.priceMap.keys()).sort();
    const lastD = offDates[offDates.length - 1];
    let calls = 0;
    MDF.lastClosedDateStr = () => '2099-12-31';
    envR.E.YahooFinanceFetcher.fetchRange = async () => {
      calls++;
      const pm = new Map(offDates.slice(-5).map(d => [d, off.priceMap.get(d)]));
      pm.set('2099-01-05', off.priceMap.get(lastD) * (1 + 0.01 * calls));
      return { priceMap: pm, divMap: new Map() };
    };
    const a1 = await MDF.fetchChartData('SPY', 2099, 2099, { offlineOnly: false });
    await MDF.fetchChartData('SPY', 2099, 2099, { offlineOnly: false });
    assert.strictEqual(calls, 1, 'second call should hit the session cache');
    const a3 = await MDF.fetchChartData('SPY', 2099, 2099, { offlineOnly: false, force: true });
    assert.strictEqual(calls, 2, 'force refresh must bypass the session/IndexedDB cache');
    assert.ok(a3.priceMap.get('2099-01-05') > a1.priceMap.get('2099-01-05'));
    envR.E.YahooFinanceFetcher.fetchRange = async () => null;
    const a4 = await MDF.fetchChartData('SPY', 2099, 2099, { offlineOnly: false, force: true });
    assert.ok(a4.refreshFailed && !a4.tailFailed && a4.priceMap.has('2099-01-05'), 'failed forced refresh must keep the previous tail');
  });

  // 14. v18.4 회귀: 타이밍 격자·HAC 검정, MC 취득가 보정, DSR 시행 집계, 100% 맞춤, 필터 0개, 빌드 순서, 휴장일·라벨
  await check('v18.4: grid/HAC timing evidence, MC basis calibration, DSR trial dedup, weight normalize, empty filter, holidays & labels', async () => {
    const U = E.QuantUtils, MT = E.MarketTimingEngine;
    // (1) 통계 보조: Holm 보정, HAC 분산, 격자 위상 평균
    assert.strictEqual(JSON.stringify(U.holmAdjust([0.01, 0.04, 0.03]).map(x => +x.toFixed(10))), '[0.03,0.06,0.06]');
    assert.strictEqual(U.hacVariance([1, -1, 1, -1], 0), 4);
    assert.strictEqual(U.hacVariance([1, -1, 1, -1], 1, 'uniform'), -2);
    assert.strictEqual(U.hacVariance([1, -1, 1, -1], 1, 'bartlett'), 1);
    const toy = MT.tierEvidence([1, 2, 3, 4, 5, 6], Int8Array.from([0, 0, 1, 0, 1, 1]), 2, 0, 5, 2);
    assert.ok(Math.abs(toy[0].mean - 2) < 1e-12 && Math.abs(toy[1].mean - 5) < 1e-12 && Math.abs(toy[0].rest - 5) < 1e-12, JSON.stringify(toy.map(t => [t.mean, t.rest])));
    // 길이 편향: 경계를 처음 스친 하루짜리 스파이크(+50) 뒤에 1,000일 수익 0 국면이 이어지면
    // 탐욕적 첫 진입 표집은 스파이크가 1표를 독점해 평균 12.5, 격자 위상 평균은 ≈0 이어야 한다
    const Ny = 4000, yv = new Float64Array(Ny).fill(10), gv = new Int8Array(Ny).fill(1);
    yv[1500] = 50; gv[1500] = 0;
    for (let i = 1501; i <= 2500; i++) { yv[i] = 0; gv[i] = 0; }
    const lb = MT.tierEvidence(yv, gv, 2, 0, Ny - 1, 252);
    assert.ok(lb[0].mean < 1, `grid mean must not be dominated by the first-entry spike: ${lb[0].mean}`);
    // (2) 실데이터 검정: 'lo > 0' ⇔ 'p < 0.05', 판정은 Holm 보정 p 로
    const td = await MT.analyze({ offlineOnly: true });
    const fam = td.tierStats.filter(t => t.vsRest && t.vsRest.pAdj !== undefined);
    assert.strictEqual(fam.length, td.evidence.tiersTested);
    assert.ok(fam.every(t => t.vsRest.pAdj >= t.vsRest.p));
    assert.ok(td.current.reasons.every(r => !r.includes('41년 일관성')), 'hardcoded 41-year wording');

    // (3) 시대 라벨: 2020년 이후 시세만 있는 폴백에서도 역순 라벨('21-99')이 없어야 함
    const envS = makeEnv();
    const MDFs = envS.E.MarketDataFetcher;
    const origFull = MDFs.getOfflineFull.bind(MDFs);
    const cut = (s) => s && { ...s, priceMap: new Map([...s.priceMap].filter(([d]) => d >= '2020-01-01')), divMap: new Map([...(s.divMap || new Map())].filter(([d]) => d >= '2020-01-01')) };
    MDFs.getOfflineFull = (sym) => cut(origFull(sym));
    MDFs.fetchChartData = async (sym) => cut(origFull(sym));
    const tdS = await envS.E.MarketTimingEngine.analyze({ offlineOnly: true });
    assert.ok(tdS.available, tdS.error);
    const ordered = (lb2) => { const [a, b] = lb2.split('-').map(Number); return a <= b; };
    assert.ok(tdS.decadeLabels.length >= 1 && tdS.decadeLabels.every(ordered), JSON.stringify(tdS.decadeLabels));
    assert.ok(tdS.decadeLabels[0].startsWith(tdS.sampleStart.slice(2, 4)), JSON.stringify(tdS.decadeLabels));
    assert.strictEqual(tdS.halfLabels[0], '해당 없음');
    assert.strictEqual(JSON.stringify(Object.keys(tdS.tierStats[0].decades)), JSON.stringify(tdS.decadeLabels));

    // (4) 몬테카를로 취득가: 실제 월간 경로 재생 시 세후 청산금이 실제 시뮬레이터와 일치(v18.3 근사는 +5% 과대)
    const MC = E.MonteCarloEngine;
    const origCal = MC.calibrateBasisStep;
    let cap = null;
    MC.calibrateBasisStep = function (mr, deps, lc, target, ...rest) {
      const legacy = lc.usRebalStepFracM;
      const r = origCal.call(MC, mr, deps, lc, target, ...rest);
      cap = { mr: mr.slice(), deps: deps.slice(), lc: { ...lc }, legacy, cal: r };
      return r;
    };
    try {
      for (const [alloc, freq, maxLegacyErr] of [[{ TQQQ: 50, TLT: 50 }, 'quarterly', 0.03], [{ SPY: 100 }, 'none', null]]) {
        const keys = Object.keys(alloc);
        const l = await E.DataPipeline.load(keys, 2012, 2026, { offlineOnly: true });
        const c = E.CalendarBuilder.build(l.raw, keys, '2012-01-01');
        const pr = E.MultiFactorSynthesisEngine.process(l.raw, c.dates);
        const e = U.lastIndexLE(c.dates, '2025-12-31');
        const ctx = E.BacktestRunner.buildContext(c.dates, pr, l.fx, 0, e);
        const cfg = { investConfig: { mode: 'lumpSum', lumpSumKrw: 50_000_000, monthlyKrw: 0 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
        const spec = { key: 'X', name: 'X', allocations: alloc, rebalanceFreq: freq, isMix: keys.length > 1 };
        const sim = E.PortfolioSimulator.run(spec, ctx, cfg, 0, e);
        cap = null;
        E.BacktestRunner.analyzeSim(spec, sim, ctx, 0, e, 120, { config: cfg, skipFF: true, skipRolling: true });
        assert.ok(cap && isFinite(cap.cal), 'basis calibration did not run');
        const rc = MC.replay(cap.mr, cap.deps, cap.lc, cap.cal);
        assert.ok(Math.abs(rc.afterTax / sim.finalVal - 1) < 0.002, `${keys} replay ${rc.afterTax} vs actual ${sim.finalVal}`);
        if (maxLegacyErr) assert.ok(MC.replay(cap.mr, cap.deps, cap.lc, cap.legacy).afterTax / sim.finalVal - 1 > maxLegacyErr, 'legacy approximation bias no longer reproduced');
      }
    } finally { MC.calibrateBasisStep = origCal; }

    // (5) DSR: 2차(실데이터) 스크리닝이 1차와 같은 조합을 다시 세지 않음 / 단일 자산은 유효시행 1
    const OE = E.PortfolioOptimizerEngine;
    const origScreen = OE.screen;
    const screens = [];
    OE.screen = async function (payload) { const r = await origScreen.call(OE, payload); screens.push({ r, skip: (payload.skipTrialKeys || []).length }); return r; };
    try {
      const ocfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
      const o2 = await OE.optimize({ startMonth: '2005-01', endMonth: '2014-12', universeType: 'selected', selectedTickers: ['SPY', 'QQQ', 'TLT', 'SPMO'], rebalanceFreq: 'yearly', excludeSynthetic: false, config: ocfg });
      assert.ok(!o2.error && screens.length === 2, o2.error);
      const [s1, s2] = screens;
      assert.strictEqual(s2.skip, s1.r.trials);
      assert.ok(s2.r.trials < s2.r.evaluated, 'duplicate combos of the real-data screen must not be re-counted');
      assert.strictEqual(o2.totalEvaluated, s1.r.trials + s2.r.trials);
      for (const c of Object.values(o2.champions)) assert.ok(c.nEff <= o2.totalEvaluated);
      screens.length = 0;
      const o1 = await OE.optimize({ startMonth: '2005-01', endMonth: '2025-12', universeType: 'selected', selectedTickers: ['SPY'], rebalanceFreq: 'yearly', excludeSynthetic: false, config: ocfg });
      assert.strictEqual(o1.totalEvaluated, 1);
      for (const c of Object.values(o1.champions)) {
        assert.strictEqual(c.nEff, 1, 'single trial must not get a multiple-testing penalty');
        if (c.sharpe > 0) assert.ok(c.dsrProb > 50, `single-trial DSR ${c.dsrProb} with positive Sharpe`);
      }
    } finally { OE.screen = origScreen; }

    // (6) ⚡ 100% 맞춤: 0% 자산은 그대로, 음수 없이 합계 정확히 100.0
    const envM = makeEnv();
    envM.E.UIController.scheduleAutoRun = () => {};
    envM.E.UIController.renderCustomMixes = () => {};
    const MS = envM.E.MixStore;
    MS.save = () => {};
    for (const [alloc, zeroKey] of [[{ SPY: 1, QQQ: 1, TLT: 1, SCHD: 1, VTI: 1, IWM: 1, GLD: 0 }, 'GLD'], [{ SPY: 33.4, QQQ: 33.4, TLT: 33.4, GLD: 0 }, 'GLD'], [{ SPY: 1, QQQ: 1, TLT: 1, SCHD: 1, VTI: 1, IWM: 1, GLD: 0.1 }, null]]) {
      MS.list.length = 0;
      MS.list.push({ id: 'mix_t', name: 't', enabled: true, rebalanceFreq: 'yearly', allocations: { ...alloc } });
      envM.E.UIController.autoNormalizeMixWeights('mix_t');
      const w = MS.list[0].allocations;
      const vals = Object.values(w);
      assert.ok(vals.every(v => v >= 0), `negative weight: ${JSON.stringify(w)}`);
      assert.strictEqual(Math.round(vals.reduce((a, v) => a + v, 0) * 10), 1000, JSON.stringify(w));
      if (zeroKey) assert.strictEqual(w[zeroKey], 0, `0% asset got weight: ${JSON.stringify(w)}`);
      else assert.ok(w.GLD > 0);
    }
    assert.strictEqual(MS.sanitize({ name: '   ', allocations: { SPY: 100 } }).name, '이름 없는 전략');

    // (7) '실데이터만 보기'로 결과가 0개면 5축 점수 카드·몬테카를로 대상 목록도 비움
    const envF = makeEnv();
    const UF = envF.E.UIController;
    const lF = await envF.E.DataPipeline.load(['SPMO', 'VOO'], 2000, 2026, { offlineOnly: true });
    const cF = envF.E.CalendarBuilder.build(lF.raw, ['SPMO', 'VOO'], '2000-01-01');
    const pF = envF.E.MultiFactorSynthesisEngine.process(lF.raw, cF.dates);
    const eF = envF.E.QuantUtils.lastIndexLE(cF.dates, '2026-12-31');
    const ctxF = envF.E.BacktestRunner.buildContext(cF.dates, pF, lF.fx, 0, eF);
    const cfgF = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const resF = await envF.E.BacktestRunner.runAll(['SPMO', 'VOO'].map(t => ({ key: t, name: t, allocations: { [t]: 100 }, rebalanceFreq: 'none', isMix: false })), ctxF, cfgF, 324);
    UF.currentResults = resF; UF.currentDates = cF.dates.slice(0, eF + 1); UF.currentConfig = cfgF;
    UF.hideSynthetic = false;
    UF.renderScoreBreakdownView();
    assert.ok(envF.getEl('scoreCardsGrid').innerHTML.length > 100, 'score cards should render before filtering');
    UF.activeTab = 'montecarlo';
    UF.toggleSyntheticFilter(true);
    const sg = envF.getEl('scoreCardsGrid').innerHTML;
    assert.ok(!sg.includes('SPMO') && !sg.includes('VOO') && sg.includes('실데이터 전략이 없습니다'), sg.slice(0, 200));
    assert.strictEqual(envF.getEl('scoreExplanationBox').innerHTML, '');
    assert.ok(envF.getEl('chartTabDescription').textContent.includes('실데이터 전략이 없습니다'));
    UF.toggleSyntheticFilter(false);

    // (8) 기타: 빌드 스크립트 순서, 휴장일, VTI 상장월, 확인된 특별배당, 강제 갱신 Worker 캐시 우회
    const iAudit = pySrc.indexOf('divs, notes, check = audit_dividends(sym, divs, adj, close)');
    const iRecalc = pySrc.indexOf('err = reconstruct_error(adj, check, close)');
    assert.ok(iAudit > 0 && iRecalc > iAudit, 'reconstruction error must be recomputed after the dividend audit');
    const MDF = E.MarketDataFetcher;
    assert.ok(MDF.marketHolidays(2028, true).has('2028-12-29') && !MDF.marketHolidays(2028, true).has('2028-12-31'), 'KRX year-end on weekend → previous Friday');
    assert.ok(MDF.marketHolidays(2026, true).has('2026-07-17') && MDF.marketHolidays(2026, true).has('2026-06-03'));
    assert.strictEqual(MDF.countTradingDaysBetween('005930.KS', '2027-02-05', '2027-02-10'), 1);
    assert.strictEqual(E.TICKER_UNIVERSE.VTI.inceptDate, '2001-07');
    const msft = MDF.getOfflineFull('MSFT');
    assert.ok(E.PriceSeriesNormalizer.suspiciousDividends(msft, '2004-01-01', '2004-12-31', 0.10).some(x => x.date === '2004-11-15'));
    assert.strictEqual(E.PriceSeriesNormalizer.suspiciousDividends(msft, '2004-01-01', '2004-12-31', 0.10, 'MSFT').length, 0, 'verified special dividend still flagged');
    const envV = makeEnv();
    const urls = [];
    envV.E.YahooFinanceFetcher.fetchRange = async (sym, p1, p2) => { urls.push(p2); return null; };
    const yNow = new Date().getUTCFullYear();
    await envV.E.YahooFinanceFetcher.fetchChartData('^VIX', yNow - 2, yNow);
    await envV.E.YahooFinanceFetcher.fetchChartData('^VIX', yNow - 2, yNow, { force: true });
    assert.ok(urls[0] === Math.floor(Date.UTC(yNow, 11, 31, 23, 59) / 1000) && urls[1] < urls[0] && urls[1] % 60 === 0, `force must change the request end time: ${urls}`);
  });

  // 15. v18.5 회귀: 인적분할·상장일 기업행위 보정, 최적화 탐색의 상장 월 규칙, 보충 시세 메모 만료, 대기 전략 겹침 보정
  await check('v18.5: corporate-action fixes (NAVER/Samsung Biologics spin-offs, KB listing), optimizer listing rule, tail memo expiry, wait-analysis HAC CI', async () => {
    const PSN = E.PriceSeriesNormalizer, MDF = E.MarketDataFetcher;
    const evRet = (s, a, b) => s.priceMap.get(b) / s.priceMap.get(a) - 1;
    // (1) NAVER 2013 인적분할: 원본은 07-30 +46% → 08-01 −31% 가짜 왕복, 08-29 +33% 가짜 급등 → 주주 실제 수익 +2.6%
    const nv = MDF.getOfflineFull('NAVER');
    const rNv = PSN.spinoffHolderReturn(PSN.KNOWN_CORPORATE_ACTIONS['035420.KS'].spinoffs[0]);
    assert.ok(Math.abs(rNv - 0.0255) < 0.001, `NAVER holder return ${rNv}`);
    assert.ok(Math.abs(evRet(nv, '2013-07-29', '2013-08-29') - rNv) < 1e-9, `NAVER event return ${evRet(nv, '2013-07-29', '2013-08-29')}`);
    const nvD = Array.from(nv.priceMap.keys()).filter(d => d >= '2013-07-01' && d <= '2013-09-30');
    for (let i = 1; i < nvD.length; i++) {
      const r = nv.priceMap.get(nvD[i]) / nv.priceMap.get(nvD[i - 1]) - 1;
      assert.ok(Math.abs(r) < 0.15, `NAVER spurious jump ${nvD[i]} ${r}`);
    }
    // 재상장 이후 시세와 배당률은 그대로 (보정은 재상장 이전만 소급)
    const nvRaw = E.EMBEDDED_OFFLINE_MARKET_DB.prices['035420.KS'];
    assert.ok(Math.abs(nv.priceMap.get('2013-08-30') / nv.priceMap.get('2013-08-29') - nvRaw['2013-08-30'] / nvRaw['2013-08-29']) < 1e-9);
    // (2) 삼성바이오로직스 2025 인적분할: 원본은 삼성에피스홀딩스 가치 누락(−4.7%) → 주주 실제 수익 +7.9%
    const sb = MDF.getOfflineFull('삼성바이오로직스');
    assert.ok(Math.abs(evRet(sb, '2025-10-29', '2025-11-24') - 0.0785) < 0.001, `SB event return ${evRet(sb, '2025-10-29', '2025-11-24')}`);
    // (3) 보정은 단위 관례와 무관하고(구주 단위·신주 단위 원본 모두 같은 결과) 다시 적용해도 그대로
    const so = PSN.KNOWN_CORPORATE_ACTIONS['035420.KS'].spinoffs[0];
    const mkSeries = (pre, spike, rel) => ({
      priceMap: new Map([['2013-07-26', pre * 0.99], ['2013-07-29', pre], ['2013-07-30', spike], ['2013-07-31', spike], ['2013-08-01', pre], ['2013-08-28', pre], ['2013-08-29', rel], ['2013-08-30', rel * 1.01]]),
      divMap: new Map([['2013-07-26', 1]])
    });
    for (const pre of [so.preClose, so.preClose / so.keep]) {
      const s = PSN.applyCorporateActions('035420.KS', mkSeries(pre, so.preClose / so.keep, so.relistClose));
      assert.ok(Math.abs(evRet(s, '2013-07-29', '2013-08-29') - rNv) < 1e-9, `unit convention changed the event return (pre=${pre})`);
      assert.ok(Math.abs(evRet(s, '2013-07-29', '2013-07-31')) < 1e-12, 'halt days must be flat at the pre-halt close');
      assert.ok(Math.abs(s.divMap.get('2013-07-26') / s.priceMap.get('2013-07-29') - 1 / pre) < 1e-12, 'pre-event dividend yield must be preserved');
    }
    const again = PSN.applyCorporateActions('035420.KS', { priceMap: new Map(nv.priceMap), divMap: new Map(nv.divMap) });
    let maxDiff = 0;
    nv.priceMap.forEach((v, d) => { maxDiff = Math.max(maxDiff, Math.abs(again.priceMap.get(d) / v - 1)); });
    assert.ok(maxDiff < 1e-12, `corporate-action correction must be idempotent (${maxDiff})`);
    // (4) KB금융: 상장(2008-10-10) 이전 정체 가격 제거, 첫 완전 거래월 2008-11
    const kb = MDF.getOfflineFull('KB금융');
    assert.strictEqual(Array.from(kb.priceMap.keys()).sort()[0], '2008-10-10');
    assert.strictEqual(E.TICKER_UNIVERSE['KB금융'].inceptDate, '2008-11');
    assert.ok(E.UIController.isStaticallyUnavailable('KB금융', '2008-10') && !E.UIController.isStaticallyUnavailable('KB금융', '2008-11'));
    // (5) 백테스트 영향과 안내: NAVER 2010~2016 거치식 XIRR 18.6% → 약 14.2%
    const yN = await (async () => {
      const l = await E.DataPipeline.load(['NAVER', 'SPY'], 2010, 2026, { offlineOnly: true });
      const c = E.CalendarBuilder.build(l.raw, ['NAVER'], '2010-01-01');
      const pr = E.MultiFactorSynthesisEngine.process(l.raw, c.dates);
      const e = E.QuantUtils.lastIndexLE(c.dates, '2016-12-31');
      return { l, c, pr, e, ctx: E.BacktestRunner.buildContext(c.dates, pr, l.fx, 0, e) };
    })();
    const cfgN = { investConfig: { mode: 'lumpSum', lumpSumKrw: 50_000_000, monthlyKrw: 0 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const rN = (await E.BacktestRunner.runAll([{ key: 'NAVER', name: 'NAVER', allocations: { NAVER: 100 }, rebalanceFreq: 'none', isMix: false }], yN.ctx, cfgN, 84)).NAVER;
    assert.ok(rN.annualizedXIRR > 12 && rN.annualizedXIRR < 16, `NAVER 2010-2016 XIRR ${rN.annualizedXIRR}`);
    const nsN = [];
    E.UIController.collectNotices(nsN, { loaded: yN.l, processed: yN.pr, ctx: yN.ctx, strategyAssets: ['NAVER'], calendar: yN.c.calendar, config: cfgN, s: 0, e: yN.e });
    assert.ok(nsN.some(n => n.text.includes('[기업행위 보정]') && n.text.includes('+2.6%')), 'corporate-action notice missing');
    // (6) 최적화 탐색도 화면과 같은 상장 월 규칙: 상장 전 정체 가격의 KB금융이 '최고 점수'로 뽑히던 괴리 제거
    const cfgO = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const optK = await E.PortfolioOptimizerEngine.optimize({ startMonth: '2004-01', endMonth: '2008-06', universeType: 'selected', selectedTickers: ['KB금융', '카카오', '삼성전자', '현대차'], rebalanceFreq: 'yearly', excludeSynthetic: false, config: cfgO });
    assert.ok(!optK.error, optK.error);
    assert.strictEqual(JSON.stringify(Array.from(optK.staticExcluded)), '["KB금융","카카오"]');
    for (const c of Object.values(optK.champions)) {
      assert.ok(!('KB금융' in c.allocations) && !('카카오' in c.allocations), `pre-listing asset in champion: ${JSON.stringify(c.allocations)}`);
      assert.ok(Object.keys(c.allocations).every(t => !E.UIController.isStaticallyUnavailable(t, '2004-01')), 'champion must be runnable by the backtest');
    }
    const optNone = await E.PortfolioOptimizerEngine.optimize({ startMonth: '2004-01', endMonth: '2008-06', universeType: 'selected', selectedTickers: ['KB금융', '카카오'], rebalanceFreq: 'yearly', excludeSynthetic: false, config: cfgO });
    assert.ok(optNone.error && optNone.error.includes('2004-01'));
    // (7) 최근 시세 보충 메모는 같은 마감 기준일 안에서만 재사용
    const envT = makeEnv();
    const MT2 = envT.E.MarketDataFetcher;
    const offT = MT2.getOfflineFull('SPY');
    const offTD = Array.from(offT.priceMap.keys()).sort();
    let cut = '2099-12-30', tCalls = 0, failNext = false;
    MT2.lastClosedDateStr = () => cut;
    envT.E.YahooFinanceFetcher.fetchRange = async () => {
      tCalls++;
      if (failNext) return null;
      const pm = new Map(offTD.slice(-5).map(d => [d, offT.priceMap.get(d)]));
      pm.set(cut, offT.priceMap.get(offTD[offTD.length - 1]) * 1.01);
      return { priceMap: pm, divMap: new Map() };
    };
    const t1 = await MT2.fetchChartData('SPY', 2099, 2099, { offlineOnly: false });
    await MT2.fetchChartData('SPY', 2099, 2099, { offlineOnly: false });
    assert.strictEqual(tCalls, 1, 'same cutoff must reuse the session memo');
    cut = '2099-12-31';
    const t2 = await MT2.fetchChartData('SPY', 2099, 2099, { offlineOnly: false });
    assert.strictEqual(tCalls, 2, 'a new market close must refetch the recent tail');
    assert.ok(t1.priceMap.has('2099-12-30') && t2.priceMap.has('2099-12-31'));
    cut = '2100-01-04'; failNext = true;
    const t3 = await MT2.fetchChartData('SPY', 2099, 2100, { offlineOnly: false });
    assert.ok(t3.refreshFailed && t3.priceMap.has('2099-12-31'), 'failed refetch must keep the earlier tail');
    // (8) 대기 전략 비교: 21거래일 간격 시행의 1년 창 겹침을 HAC 로 보정한 95% 구간
    const MTE = E.MarketTimingEngine;
    const vI = Array.from({ length: 40 }, (_, i) => Math.sin(i * 1.7) * 5);
    assert.ok(Math.abs(MTE.overlapMeanCI(vI, vI.map((_, i) => i * 300), 251).nEff - 40) < 1e-9, 'non-overlapping trials must keep nEff = n');
    const vC = [], iC = [];
    for (let c = 0; c < 10; c++) for (let r = 0; r < 4; r++) { vC.push(Math.sin(c * 2.3) * 5); iC.push(c * 400 + r * 21); }
    assert.ok(Math.abs(MTE.overlapMeanCI(vC, iC, 251).nEff - 10) < 1e-6, 'fully overlapping clusters must count once');
    const td = await MTE.analyze({ offlineOnly: true });
    const wa = td.waitAnalysis;
    assert.ok(wa.edge1yCI && wa.edge1yCI.nEff < wa.trials && wa.edge1yCI.lo < wa.edge1y && wa.edge1yCI.hi > wa.edge1y);
    const UT = E.UIController;
    UT.timingData = td;
    UT.renderMarketTiming();
    const wHtml = getEl('timingWaitBox').innerHTML;
    assert.ok(wHtml.includes('95% 구간') && wHtml.includes('독립 환산 n≈'), wHtml.slice(0, 300));
    const sig1 = wa.edge1yCI.lo > 0 || wa.edge1yCI.hi < 0;
    assert.ok(wHtml.includes(sig1 ? '0과 구분됩니다' : '통계적으로 구분되지 않습니다'));
  });

  // 16. v18.6 회귀: 기간 프리셋 강조, 타이밍 진단의 일시·분할 비교·원화 기준·실제 현금금리·데이터 지연·등급 안정성
  await check('v18.6: period-preset highlight follows the real range; timing split/KRW/cash/staleness/stability', async () => {
    // (1) 기간 프리셋: '1985~ 전체' 버튼이 HTML에 초록색으로 고정돼 있지 않고, 실제 입력 기간과 일치하는 버튼만 강조
    const allBtnHtml = html.match(/<button[^>]*data-period-preset="all"[^>]*>/)[0];
    assert.ok(!allBtnHtml.includes('emerald'), 'the 1985~ preset must not be hard-coded as active');
    assert.strictEqual((html.match(/data-period-preset="/g) || []).length, 6);
    const envP = makeEnv();
    const UP = envP.E.UIController;
    const keys = ['3y', '5y', '10y', '2000', '2008', 'all'];
    const btns = keys.map(k => ({ dataset: { periodPreset: k }, className: '', attrs: {}, setAttribute(a, v) { this.attrs[a] = v; } }));
    const origQSA = envP.sandbox.document.querySelectorAll;
    envP.sandbox.document.querySelectorAll = (sel) => sel === '[data-period-preset]' ? btns : origQSA(sel);
    UP.runBacktest = () => {};
    const ym = UP.getCurrentYearMonth();
    const activeKeys = () => btns.filter(b => b.className.includes('emerald')).map(b => b.dataset.periodPreset);
    UP.setPeriodPreset('all');
    assert.deepStrictEqual(activeKeys(), ['all']);
    UP.setPeriodPreset('5y');
    assert.deepStrictEqual(activeKeys(), ['5y'], 'clicking another preset must move the highlight');
    assert.strictEqual(btns[5].attrs['aria-pressed'], 'false');
    assert.strictEqual(btns[1].attrs['aria-pressed'], 'true');
    envP.getEl('startMonth').value = '1999-05'; UP.onDateChange();
    assert.deepStrictEqual(activeKeys(), [], 'a hand-typed range must clear every preset');
    envP.getEl('startMonth').value = '2000-01'; envP.getEl('endMonth').value = ym; UP.onDateChange();
    assert.deepStrictEqual(activeKeys(), ['2000'], 'typing a preset range must light that preset');
    const [yy] = ym.split('-');
    envP.getEl('endMonth').value = `${+yy - 1}-12`; UP.onDateChange();
    assert.deepStrictEqual(activeKeys(), [], 'an earlier end month matches no preset');

    // (2) 타이밍 진단: 분할 처방 문구 제거
    const MTE = E.MarketTimingEngine;
    for (const t of MTE.TIERS) assert.ok(!/\d~\d회 분할|\d~\d개월에 나눠|분할 접근을 검토/.test(t.actionIfSupported), `unsupported split prescription: ${t.key}`);
    const td = await MTE.analyze({ offlineOnly: true });
    // (3) 일시 vs 3·6개월 분할: 등급별 표본 합 = 전체, 평균 정합, 겹침 보정으로 nEff < n, 구간이 평균을 포함
    const sa = td.splitAnalysis;
    assert.strictEqual(JSON.stringify(sa.plans.map(p => p.months)), '[3,6]');
    for (const p of sa.plans) {
      const tiers = Object.values(p.byTier).filter(Boolean);
      assert.strictEqual(tiers.reduce((a, s) => a + s.n, 0), p.all.n);
      const wMean = tiers.reduce((a, s) => a + s.mean * s.n, 0) / p.all.n;
      assert.ok(Math.abs(wMean - p.all.mean) < 1e-9);
      for (const s of [p.all, ...tiers]) {
        assert.ok(s.nEff > 1 && s.nEff < s.n, 'daily-start windows overlap, so nEff must be far below n');
        assert.ok(s.lo < s.mean && s.mean < s.hi && s.winPct >= 0 && s.winPct <= 100);
      }
    }
    // (4) 현금은 당시 미국 단기금리: 1989년 ≈ 8%, 2013년 ≈ 0%
    const HIR = vm.runInContext('HistoricalInterestRates', envP.sandbox);
    assert.ok(HIR.rfDaily('1989-06-15') * 252 > 0.06 && HIR.rfDaily('2013-06-14') * 252 < 0.005);
    assert.strictEqual(td.waitAnalysis.cashBasis, 'us_short_rate');
    assert.ok(td.waitAnalysis.avgCashAnnPct > 0 && td.waitAnalysis.avgCashAnnPct < 10);
    assert.ok(!('cashRatePct' in td.waitAnalysis));
    // (5) 원화 기준: 환율이 일정하면 원화 결과 = 달러 결과 (계산 경로 검증), 실제 환율로는 별도 결과
    const kb = td.krwBasis;
    assert.ok(kb && kb.from >= '1997-12-16' && kb.from <= '1997-12-31' && kb.byTier.length === 5);
    const envK = makeEnv();
    const MFK = envK.E.MarketDataFetcher;
    const origOff = MFK.getOfflineFull.bind(MFK);
    MFK.getOfflineFull = (t) => {
      if (t !== 'KRW=X') return origOff(t);
      const g = origOff('^GSPC');
      return { priceMap: new Map(Array.from(g.priceMap.keys()).filter(dt => dt >= '1997-12-01').map(dt => [dt, 1200])), divMap: new Map() };
    };
    const tdFlat = await envK.E.MarketTimingEngine.analyze({ offlineOnly: true });
    for (const k of tdFlat.krwBasis.byTier) {
      if (k.usd === null) continue;
      assert.ok(Math.abs(k.krw - k.usd) < 1e-9 && Math.abs(k.fx1yAvg) < 1e-12, `flat FX must leave KRW = USD (${k.key})`);
    }
    // (6) 데이터 지연·등급 안정성
    assert.strictEqual(td.staleTradingDays, E.MarketDataFetcher.countTradingDaysBetween('SPY', td.asOf, td.latestClosed));
    const st = td.current.stability;
    assert.ok(st.windowDays === 20 && st.sameTierDays >= 1 && st.sameTierDays <= 20);
    if (st.lowerBound !== null) assert.ok(Math.abs(st.toLower - (td.current.score - st.lowerBound)) < 0.051);
    assert.strictEqual(st.nearBoundary, Math.min(...[st.toLower, st.toUpper].filter(v => v !== null)) < 3);
    // (7) 화면: 판정 상자·사후 검증 탭에 새 비교가 그려짐
    const UT = E.UIController;
    UT.timingData = td;
    UT.renderMarketTiming();
    const vHtml = getEl('timingVerdictBox').innerHTML;
    assert.ok(vHtml.includes('목돈 투입 방식') && vHtml.includes('원화 환산') && vHtml.includes('같은 등급'), vHtml.slice(0, 200));
    assert.strictEqual(vHtml.includes('거래일 미반영'), td.staleTradingDays > 0);
    assert.ok(getEl('timingSplitBox').innerHTML.includes('전체 거래일') && getEl('timingKrwBox').innerHTML.includes('원화 투자자 기준'));
    assert.ok(getEl('timingWaitBox').innerHTML.includes('당시 미국 단기금리'));
    // (8) 로드 시 자동 보충: 기준일이 늦으면 캐시 사용 일반 보충(VIX/VXN 제외)을 한 번만, 실패하면 기존 화면 유지
    const envA = makeEnv();
    const UA = envA.E.UIController, MA = envA.E.MarketTimingEngine;
    const calls = [];
    let nextAsOf = '2099-01-02';
    MA.analyze = async (opt) => { calls.push(opt); return { ...td, asOf: nextAsOf, staleTradingDays: 0 }; };
    UA.timingData = { ...td, staleTradingDays: 3 };
    await UA.autoRefreshTimingIfStale();
    assert.strictEqual(JSON.stringify(calls[0]), '{"offlineOnly":false,"forceRefresh":false,"fetchVol":false}');
    assert.strictEqual(UA.timingData.asOf, '2099-01-02');
    assert.strictEqual(envA.toasts.length, 0, 'automatic refresh must stay silent');
    await UA.autoRefreshTimingIfStale();
    assert.strictEqual(calls.length, 1, 'automatic refresh runs once per page load');
    const kept = UA.timingData;
    nextAsOf = '2099-01-02';
    await UA.refreshMarketTiming('auto');
    assert.strictEqual(UA.timingData, kept, 'an automatic refresh that adds no new day keeps the current view');
    // (9) 같은 종목·마감일 보충 요청이 동시에 오면 한 번만 수신
    const envI = makeEnv();
    const MI = envI.E.MarketDataFetcher;
    const offI = MI.getOfflineFull('SPY');
    const offID = Array.from(offI.priceMap.keys()).sort();
    let iCalls = 0;
    MI.lastClosedDateStr = () => '2099-12-30';
    envI.E.YahooFinanceFetcher.fetchRange = async () => {
      iCalls++;
      await new Promise(r => setTimeout(r, 5));
      const pm = new Map(offID.slice(-5).map(dt => [dt, offI.priceMap.get(dt)]));
      pm.set('2099-12-30', offI.priceMap.get(offID[offID.length - 1]));
      return { priceMap: pm, divMap: new Map() };
    };
    const [r1, r2] = await Promise.all([MI.withRecentTail('SPY', offI), MI.withRecentTail('SPY', offI)]);
    assert.strictEqual(iCalls, 1, 'concurrent tail requests must share one fetch');
    assert.ok(r1 === r2 && r1.tailAdded === 1);
  });

  // 17. v18.7 회귀: 휴대폰 글자 넘침, 상태 설명과 지표의 일치, 덜 올라온 시세 캐시, 본문 수신 시간 제한, 국내 마감 기준, 만료 캐시 정리
  await check('v18.7: no unwrappable long text on phones, state wording matches indicators, incomplete-tail caching, body timeout, KR cutoff, cache pruning', async () => {
    // (1) 휴대폰 넘침: 줄바꿈이 막힌(whitespace-nowrap) 글자는 320px 화면의 판정 상자(안쪽 약 236px)보다 짧아야 한다
    const estWidth = (txt, px) => Array.from(txt).reduce((a, ch) => a + (/[\u1100-\uFFFF]|\p{Extended_Pictographic}/u.test(ch) ? 0.95 : 0.6) * px, 0);
    const longNowrap = (h) => [...h.matchAll(/<(?:span|div|p|b)[^>]*class="([^"]*whitespace-nowrap[^"]*)"[^>]*>([\s\S]*?)<\/(?:span|div|p|b)>/g)]
      .map(m => ({ txt: m[2].replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, 'x').trim(), px: Number((m[1].match(/text-\[(\d+)px\]/) || [])[1]) || 12 }))
      .filter(x => estWidth(x.txt, x.px) + 18 > 236);
    assert.strictEqual(longNowrap(`<span class="text-[10px] whitespace-nowrap">${'가'.repeat(30)}</span>`).length, 1, 'the detector itself must work');
    const MTE = E.MarketTimingEngine, UT = E.UIController;
    const td = await MTE.analyze({ offlineOnly: true });
    for (const tier of MTE.TIERS) {
      for (const stale of [0, 11]) {
        UT.timingData = { ...td, staleTradingDays: stale, current: { ...td.current, tier } };
        UT.renderMarketTiming();
        assert.deepStrictEqual(longNowrap(getEl('timingVerdictBox').innerHTML), [], `unwrappable long text in the verdict box (${tier.key})`);
        assert.ok(!getEl('timingHeaderBadge').className.includes('whitespace-nowrap'), 'the header badge can be ~300px wide and must wrap');
      }
    }
    UT.updateFactorBadge();
    assert.ok(!getEl('ffDataModeBadge').className.includes('whitespace-nowrap'));
    const verdict = getEl('timingVerdictBox').innerHTML;
    assert.ok(verdict.includes('min-w-0') && verdict.includes('order-first'), 'verdict text column must be shrinkable');
    assert.ok(/id="toastContainer" class="[^"]*\bleft-4\b[^"]*\bright-4\b/.test(html), 'toast must be bounded on both sides on phones');
    for (const id of ['heatmapTickerSelect', 'scoreTickerSelect']) assert.ok(new RegExp('id="' + id + '"[^>]*min-w-0 max-w-full').test(html), id + ': long mix names must not push the select off screen');
    const tableIdx = html.indexOf('min-w-[1800px]'), barIdx = html.indexOf('exportResultsToCSV');
    assert.ok(html.lastIndexOf('overflow-x-auto', tableIdx) > barIdx, 'the results toolbar must not scroll away with the table');

    // (1-2) 휴대폰 너비 차트: 몬테카를로 제목은 캔버스 밖 본문으로, 긴 믹스 이름은 범례에서 줄임, 다른 탭으로 가면 안내문 숨김
    const envN = makeEnv();
    const UN = envN.E.UIController;
    UN.renderHeatmapView = () => {};
    const series = { portfolioValues: [1, 2], investedSeries: [1, 1], twrSeries: [1, 2], rollingSharpe: [], investedKrw: 1, annualizedXIRR: 1, twrMdd: -1 };
    UN.currentDates = ['2020-01-02', '2020-01-03'];
    UN.currentResults = { long: { ...series, ticker: '[MIX] ' + '가'.repeat(60), monteCarlo: { active: true, p5: 1, p50: 2, p95: 3, lossProb: 1, actualPercentile: 40, mddP50: 10, mddP95: 20 } } };
    for (const [w, narrow] of [[295, true], [1200, false]]) {
      envN.getEl('chartCanvasContainer').clientWidth = w;
      UN.switchChartTab('portfolio');
      const lab = envN.getLastChartCfg().data.datasets[1].label;
      assert.strictEqual(lab.includes('…') && lab.length < 40, narrow, `legend ${w}: ${lab}`);
      UN.switchChartTab('montecarlo');
      assert.strictEqual(envN.getLastChartCfg().options.plugins.title.display, !narrow);
      assert.strictEqual(envN.getEl('chartNote').innerHTML.includes('원금손실 확률'), narrow);
      UN.switchChartTab('heatmap');
      assert.ok(envN.getEl('chartNote').classList.contains('hidden') && envN.getEl('chartNote').innerHTML === '');
    }
    // 타이밍 차트 로그 축: 겹치던 2,100·2,200… 눈금 없이 대표 눈금만
    UT.timingData = td; UT.setTimingChartRange('10y');
    const tick = getLastChartCfg().options.scales.yIndex.ticks.callback;
    assert.ok(tick(2000) !== null && tick(2100) === null && tick(10000) !== null);
    const wide = UT.logTick([[5e5, null, 1e10]], v => v), tight = UT.logTick([[1e8, 2e8]], v => v);
    assert.ok(wide(1e8) === 1e8 && wide(3e8) === 3e8 && wide(7e8) === null && tight(1.5e8) === 1.5e8);

    // (2) 상태 설명이 그날 지표와 일치 ('상승 추세 속'은 두 지수가 모두 200일선 위일 때만)
    const tierOf = (k) => MTE.TIERS.find(t => t.key === k);
    const stTxt = (k, o) => MTE.stateTextFor({ tier: tierOf(k), above200Cnt: 2, isCapitulation: false, isStructuralBear: false, reasonCode: '', ...o });
    assert.ok(stTxt('buy', {}).startsWith('상승 추세'));
    assert.ok(!stTxt('buy', { above200Cnt: 1 }).includes('상승 추세') && !stTxt('buy', { above200Cnt: 0 }).includes('상승 추세'));
    assert.ok(stTxt('strong_buy', { isCapitulation: true }).includes('변동성 급등과') && stTxt('strong_buy', {}).includes('뚜렷하지 않음'));
    assert.ok(stTxt('avoid', { reasonCode: 'overheated' }).includes('과열') && !stTxt('avoid', { reasonCode: 'overheated' }).includes('약세'));
    assert.ok(stTxt('avoid', { reasonCode: 'bear_knife', isStructuralBear: true }).includes('약세') && !stTxt('avoid', { reasonCode: 'bear_knife', isStructuralBear: true }).includes('과열'));
    assert.strictEqual(td.current.stateText, MTE.stateTextFor(td.current));
    assert.ok(td.current.guidance.text.startsWith(td.current.stateText));
    assert.ok(!MTE.guidanceFor(tierOf('strong_buy'), { evidence: { level: 'weak' } }).text.includes('분할 계획'), 'must not recommend splitting that the split test rejects');

    // (3) 최근 마감일이 아직 안 올라온 Yahoo 응답은 24시간 캐시에 넣지 않고, 메모도 10분만 재사용
    const envC = makeEnv();
    const MC2 = envC.E.MarketDataFetcher;
    const offC = MC2.getOfflineFull('SPY');
    const offCD = Array.from(offC.priceMap.keys()).sort();
    const lastC = offCD[offCD.length - 1];
    const dayAfter = (n) => { let ms = E.QuantUtils.parseDateUTC(lastC), ds; do { ms += 86400000; ds = new Date(ms).toISOString().slice(0, 10); } while (MC2.countTradingDaysBetween('SPY', lastC, ds) < n); return ds; };
    const d1 = dayAfter(1), d2 = dayAfter(2);
    MC2.lastClosedDateStr = () => d2;
    const saved = [];
    envC.E.QuantDataCache.get = async () => null;
    envC.E.QuantDataCache.set = async (k) => { saved.push(k); };
    let cCalls = 0, days = [d1];
    envC.E.YahooFinanceFetcher.fetchRange = async () => {
      cCalls++;
      const pm = new Map(offCD.slice(-5).map(dt => [dt, offC.priceMap.get(dt)]));
      days.forEach(dt => pm.set(dt, offC.priceMap.get(lastC)));
      return { priceMap: pm, divMap: new Map() };
    };
    const c1 = await MC2.withRecentTail('SPY', offC);
    assert.ok(c1.asOf === d1 && c1.tailComplete === false && saved.length === 0, 'an incomplete tail must not be cached for 24h');
    await MC2.withRecentTail('SPY', offC);
    assert.strictEqual(cCalls, 1, 'an incomplete tail is reused briefly');
    c1.tailFetchedAt -= MC2.TAIL_INCOMPLETE_MEMO_MS + 1;
    days = [d1, d2];
    const c2 = await MC2.withRecentTail('SPY', offC);
    assert.ok(cCalls === 2 && c2.asOf === d2 && c2.tailComplete === true && saved.length === 1, 'the missing day must be picked up without a page reload');
    c2.tailFetchedAt -= 24 * 3600000;
    await MC2.withRecentTail('SPY', offC);
    assert.strictEqual(cCalls, 2, 'a complete tail stays valid until the next close');

    // (4) 머리만 오고 본문이 멈춘 응답도 시간 제한에 걸림
    const never = () => new Promise(() => {});
    const envJ = makeEnv({ fetchImpl: async (u) => (u === 'stall-body' ? { ok: true, status: 200, json: never } : u === 'stall-head' ? never() : u === 'bad' ? { ok: false, status: 503, json: never } : { ok: true, status: 200, json: async () => ({ a: 1 }) }) });
    const QJ = envJ.E.QuantUtils;
    await assert.rejects(QJ.fetchJson('stall-body', { timeout: 50, bodyTimeout: 30 }), /timeout/);
    await assert.rejects(QJ.fetchJson('stall-head', { timeout: 30, bodyTimeout: 30 }), /timeout/);
    assert.strictEqual(JSON.stringify(await QJ.fetchJson('bad')), '{"ok":false,"status":503,"data":null}');
    assert.strictEqual(JSON.stringify(await QJ.fetchJson('good')), '{"ok":true,"status":200,"data":{"a":1}}');

    // (5) 국내 마감 기준 16:00 KST (Yahoo 국내 시세 약 20분 지연), 빌드 스크립트와 동일
    const envD = makeEnv();
    const at = (iso) => {
      const fixed = Date.parse(iso);
      envD.sandbox.Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };
    };
    at('2026-12-21T15:50:00+09:00');
    assert.strictEqual(envD.E.MarketDataFetcher.lastClosedDateStr('005930.KS'), '2026-12-20', '15:50 KST: the closing auction price may not be published yet');
    at('2026-12-21T16:00:00+09:00');
    assert.strictEqual(envD.E.MarketDataFetcher.lastClosedDateStr('005930.KS'), '2026-12-21');
    at('2026-12-21T16:30:00-05:00');
    assert.strictEqual(envD.E.MarketDataFetcher.lastClosedDateStr('SPY'), '2026-12-21');
    assert.ok(pySrc.includes('cutoff_min = 16 * 60 if is_dom else 16 * 60 + 30'), 'build script cutoff must match the app');

    // (6) 만료된 IndexedDB 항목 정리
    const QDC = envD.E.QuantDataCache;
    const now = Date.parse('2026-12-21T16:30:00-05:00');
    const rows = [['old', { timestamp: now - QDC.TTL_MS - 1 }], ['fresh', { timestamp: now - 1000 }], ['broken', {}]];
    const deleted = [];
    const req = { result: null, onsuccess: null };
    let pos = 0;
    const cursorAt = () => (pos < rows.length ? { value: rows[pos][1], delete: () => deleted.push(rows[pos][0]), continue: () => { pos++; req.result = cursorAt(); req.onsuccess(); } } : null);
    QDC._pruneExpired({ transaction: () => ({ objectStore: () => ({ openCursor: () => req }) }) });
    req.result = cursorAt(); req.onsuccess();
    assert.deepStrictEqual(deleted, ['old', 'broken']);

    // (7) 실행 중 다시 실행했다가 사전 점검에서 멈추면 앞선 실행의 진행 막대가 남지 않음
    const envB = makeEnv();
    const UB = envB.E.UIController;
    const bad = Object.keys(envB.E.TICKER_UNIVERSE).find(t => UB.isStaticallyUnavailable(t, '1990-01'));
    assert.ok(bad, 'need a ticker unavailable in 1990');
    UB.validateDateRange = () => ({ startMonth: '1990-01', endMonth: '2000-01' });
    UB.readConfig = () => ({});
    UB.setEngineStatus = () => {};
    UB.selectedTickers = [bad];
    UB.setProgress(30, '앞선 실행');
    assert.ok(!envB.getEl('progressContainer').classList.contains('hidden'));
    await UB.runBacktest();
    assert.ok(envB.getEl('progressContainer').classList.contains('hidden'), 'the progress bar of the aborted run must be hidden');
  });

  // 18. v18.8 회귀: 연준 일별 환율, 정밀 무위험금리, 새해 연도표, 지수·환율 재조정 금지, 전략 파일 안내·되돌리기, 낙폭 그래프 최저점
  await check('v18.8: Fed H.10 FX overlay & fallback, precise risk-free rates, new-year tables, no index/FX rescaling, mix import notes & undo, drawdown trough', async () => {
    const FX = E.FxHistory, MDF = E.MarketDataFetcher, plain = (x) => JSON.parse(JSON.stringify(x));
    // (1) 2014년까지는 연준 고시환율, 이후는 Yahoo 그대로
    assert.ok(FX.available() && FX.lastDate() === '2014-12-31');
    const fx = MDF.getOfflineFull('KRW=X').priceMap, fd = Array.from(fx.keys());
    assert.ok(fd.every((d, i) => i === 0 || d > fd[i - 1]), 'dates must stay sorted (buildContext walks them in order)');
    assert.ok(fd[0] < '1985-01-01', 'a 1985 start needs an earlier rate to carry forward');
    for (const [d, v] of [['1985-01-02', 829.5], ['2014-12-31', 1090.89]]) assert.strictEqual(fx.get(d), v, d);
    const yf = E.EMBEDDED_OFFLINE_MARKET_DB.prices['KRW=X'];
    fd.filter(d => d > '2014-12-31').forEach(d => assert.strictEqual(fx.get(d), yf[d], d));
    const annVol = (m, y) => { const v = Array.from(m.entries()).filter(([d]) => d.startsWith(y)).map(x => x[1]); const r = v.slice(1).map((x, i) => Math.log(x / v[i])); const mu = r.reduce((a, b) => a + b, 0) / r.length; return Math.sqrt(r.reduce((a, b) => a + (b - mu) ** 2, 0) / (r.length - 1) * 252) * 100; };
    assert.ok(annVol(fx, '2006') < 9 && annVol(fx, '2012') < 9, 'the phantom one-day FX spikes of 2003~2014 must be gone');
    assert.ok(annVol(fx, '1998') > 20, 'the 1997~98 crisis volatility must be present');
    const twice = E.PriceSeriesNormalizer.applyCorporateActions('KRW=X', { priceMap: new Map(fx), divMap: new Map() });
    assert.deepStrictEqual(Array.from(twice.priceMap.entries()), Array.from(fx.entries()), 'the overlay must be idempotent');
    // 2003-12 이전에 끝나는 기간도 '환율 수신 실패'로 표시되지 않음
    const ctxOf = async (EE, from, to) => {
      const l = await EE.DataPipeline.load(['SPY'], +from.slice(0, 4), +to.slice(0, 4), { offlineOnly: true });
      const c = EE.CalendarBuilder.build(l.raw, ['SPY'], from + '-01');
      return { l, ctx: EE.BacktestRunner.buildContext(c.dates, EE.MultiFactorSynthesisEngine.process(l.raw, c.dates), l.fx, 0, EE.QuantUtils.lastIndexLE(c.dates, to + '-31')) };
    };
    const o = await ctxOf(E, '1997-01', '1998-12');
    assert.ok(!o.ctx.fxMissing && !o.ctx.fxApprox && o.ctx.fxH10);
    assert.strictEqual(o.ctx.fx[o.ctx.dates.indexOf('1997-12-23')], fx.get('1997-12-23'));
    const ns = [];
    E.UIController.collectNotices(ns, { loaded: o.l, processed: { synthInfo: {}, prices: {}, divs: {}, firstReal: {} }, ctx: o.ctx, strategyAssets: ['SPY'], calendar: 'US', config: {}, s: 0, e: o.ctx.e });
    assert.ok(ns.some(n => n.text.includes('H.10') && n.text.includes('1997-12-16')) && !ns.some(n => n.text.includes('근사')), JSON.stringify(ns.map(n => n.text)));
    // 환율 파일을 올리지 않은 경우: 멈추지 않고 이전 방식으로 계산하며 그 사실을 알림
    const E0 = makeEnv({ skip: ['fx_history_db.js'] }).E;
    const o0 = await ctxOf(E0, '1999-01', '2005-12');
    assert.ok(o0.ctx.fxApprox && !o0.ctx.fxH10 && !o0.ctx.fxMissing && o0.ctx.fx.every(v => v > 700 && v < 2100));
    const n0 = [];
    E0.UIController.collectNotices(n0, { loaded: o0.l, processed: { synthInfo: {}, prices: {}, divs: {}, firstReal: {} }, ctx: o0.ctx, strategyAssets: ['SPY'], calendar: 'US', config: {}, s: 0, e: o0.ctx.e });
    assert.ok(n0.some(n => n.type === 'warning' && n.text.includes('fx_history_db.js')));
    assert.ok(html.indexOf('src="fx_history_db.js"') > 0 && html.indexOf('src="fx_history_db.js"') < html.indexOf('src="quant_engine.js"'));

    // (2) 미국 단기금리가 0.01%/일 단위로 뭉개지지 않음 (연환산 0%·2.52%·5.04% 만 나오던 문제)
    const rfYear = (y) => { const D = E.QUANT_FACTOR_DB; let s = 0, n = 0; D.dates.forEach((d, i) => { if (d.startsWith(y) && D.rf[i] !== null) { s += D.rf[i]; n++; } }); return s / n * 25200; };
    for (const [y, v] of [['2003', 1.02], ['2017', 0.79], ['2019', 2.12], ['2025', 4.2]]) assert.ok(Math.abs(rfYear(y) - v) < 0.1, y + ' T-bill ' + rfYear(y));

    // (3) 표에 없는 해(새해)는 가장 가까운 해의 값
    const H = E.HistoricalInterestRates, Y = E.INDEX_DIVIDEND_YIELD;
    assert.strictEqual(H.krwRfDaily('2027-01-04'), H.krwRfDaily('2026-12-30'));
    assert.strictEqual(H.krwRfDaily('1980-01-04'), H.krwRfDaily('1985-01-04'));
    assert.ok(Y['^GSPC'](2027) === Y['^GSPC'](2026) && Y['^NDX'](2030) === Y['^NDX'](2026) && Y['^GSPC'](1980) === Y['^GSPC'](1985));
    assert.ok(MDF.marketHolidays(2027, true).has('2027-05-03') && MDF.marketHolidays(2027, true).has('2027-07-19'));

    // (4) 지수·환율은 최근 시세가 어긋나도 과거를 늘리거나 줄이지 않음 (주식은 기존처럼 소급 조정)
    const envT = makeEnv(), MT = envT.E.MarketDataFetcher;
    envT.E.QuantDataCache.get = async () => null; envT.E.QuantDataCache.set = async () => {};
    let mult = 1.05;
    for (const [sym, m, expectFail] of [['^GSPC', 1.05, true], ['^GSPC', 1.004, false], ['KRW=X', 1.05, true], ['SPY', 1.05, false]]) {
      mult = m; MT._tail.clear();
      const off = MT.getOfflineFull(sym), ds = Array.from(off.priceMap.keys()), last = ds[ds.length - 1];
      let ms = E.QuantUtils.parseDateUTC(last), next; do { ms += 86400000; next = new Date(ms).toISOString().slice(0, 10); } while (MT.countTradingDaysBetween(sym, last, next) < 1);
      MT.lastClosedDateStr = () => next;
      envT.E.YahooFinanceFetcher.fetchRange = async () => ({ priceMap: new Map(ds.slice(-10).concat([next]).map(d => [d, (off.priceMap.get(d) || off.priceMap.get(last)) * mult])), divMap: new Map() });
      const r = await MT.withRecentTail(sym, off);
      assert.strictEqual(!!r.tailFailed, expectFail, sym + ' ' + m);
      const scaled = Math.abs(r.priceMap.get(ds[0]) / off.priceMap.get(ds[0]) - 1) > 1e-9;
      assert.strictEqual(scaled, sym === 'SPY', sym + ' history rescaled: ' + scaled);
    }

    // (5) 전략 파일: 개수 제한과 잘못된 전략을 구분해 알리고, 되돌리기 제공 / 믹스 삭제도 되돌리기
    const envI = makeEnv(), UI = envI.E.UIController, MS = envI.E.MixStore;
    const acts = [];
    envI.E.ToastNotifier.show = (msg, type, auto, action) => acts.push({ msg, type, action });
    UI.runBacktest = async () => {}; UI.scheduleAutoRun = () => {}; UI.renderCustomMixes = () => {};
    MS.list = [MS.sanitize({ name: '원래', allocations: { SPY: 100 } })];
    const orig = JSON.stringify(MS.list);
    const files = Array.from({ length: 12 }, (_, i) => ({ name: 'm' + i, allocations: i === 1 ? { SPY: 50, NOPE: 50 } : { SPY: 100 } })).concat([{ name: 'x', allocations: { NOPE: 100 } }]);
    let store = '[]';
    envI.sandbox.localStorage = { getItem: (k) => (k === MS.KEY ? store : null), setItem: () => {} };
    envI.sandbox.FileReader = class { readAsText() { this.onload({ target: { result: JSON.stringify(files) } }); } };
    UI.importStrategies({ target: { files: [{ size: 10 }], value: '' } });
    const im = acts[acts.length - 1];
    assert.ok(MS.list.length === 10 && im.type === 'warning' && im.msg.includes('1개 제외') && im.msg.includes('뒤쪽 2개') && im.msg.includes('NOPE') && im.msg.includes('기존 믹스 1개'), im.msg);
    im.action.onClick();
    assert.strictEqual(JSON.stringify(MS.list), orig, 'undoing an import must restore the previous mixes');
    UI.deleteMix(MS.list[0].id);
    assert.strictEqual(MS.list.length, 0);
    acts[acts.length - 1].action.onClick();
    assert.strictEqual(JSON.stringify(MS.list), orig);
    // 모두 지운 상태는 유지, 저장값이 없거나 깨졌을 때만 기본 전략
    MS.load(); assert.strictEqual(MS.list.length, 0);
    for (const v of ['{bad', 'null', null]) { store = v; MS.load(); assert.strictEqual(MS.list.length, 1, String(v)); }

    // (6) 솎아 그린 낙폭 그래프에도 최저점이 그대로 보이고, -99.97% 가 -100.0% 로 표시되지 않음
    const envU = makeEnv(), UU = envU.E.UIController, nPts = 4000;
    const tw = Array.from({ length: nPts }, (_, i) => (i === 2003 ? 0.4 : 1));
    UU.currentDates = Array.from({ length: nPts }, (_, i) => String(i)); UU.renderHeatmapView = () => {};
    UU.currentResults = { a: { ticker: 'A', portfolioValues: tw, investedSeries: tw, twrSeries: tw, rollingSharpe: [], investedKrw: 1, annualizedXIRR: 1, twrMdd: -60 } };
    UU.switchChartTab('underwater');
    assert.strictEqual(Math.min(...envU.getLastChartCfg().data.datasets[0].data), -60);
    assert.deepStrictEqual(plain([-99.97, -100, -45.67].map(v => UU.fmtMdd(v))), ['-99.97%', '-100.0%', '-45.7%']);
    // (7) 중계 서버는 성공 응답만 캐시
    const wsrc = fs.readFileSync(path.join(ROOT, 'cloudflare-worker/yahoo-proxy.js'), 'utf8');
    assert.ok(!/cacheTtl:/.test(wsrc) && /cacheTtlByStatus: \{ '200-299': CACHE_SECONDS, '300-599': 0 \}/.test(wsrc));
  });

  // 19. v18.9 회귀: 종합점수 SPY 기준 비교·공통 난수·전후반 점수, 타이밍 상태/추세 문구, 47점 미만 원인 분리, 월 적립 조절 규칙
  await check('v18.9: score vs SPY baseline, common random numbers, half-period scores, profile text, timing trend/state wording, cause split & contribution rules', async () => {
    const BR = E.BacktestRunner, QS = E.QuantScoreEngine, MTE = E.MarketTimingEngine;
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const build = async (keys, from, to) => {
      const l = await E.DataPipeline.load(keys.concat(['SPY']), +from.slice(0, 4), +to.slice(0, 4), { offlineOnly: true });
      const c = E.CalendarBuilder.build(l.raw, keys, from + '-01');
      return BR.buildContext(c.dates, E.MultiFactorSynthesisEngine.process(l.raw, c.dates), l.fx, 0, E.QuantUtils.lastIndexLE(c.dates, to + '-31'));
    };
    const spec = (key, allocations, isMix = false) => ({ key, name: key, allocations, rebalanceFreq: isMix ? 'yearly' : 'none', isMix });

    // (1) 기준선: SPY 를 고르지 않아도 고른 경우와 같은 점수, 축별 차이의 합 = 총점 차이
    const ctx = await build(['TLT', 'QQQ'], '2018-01', '2023-12');
    const months = QS.calculatePeriodMonths('2018-01', '2023-12');
    const specs = [spec('SPY', { SPY: 100 }), spec('[MIX] same', { SPY: 100 }, true), spec('TLT', { TLT: 100 }), spec('QQQ', { QQQ: 100 })];
    const res = await BR.runAll(specs, ctx, cfg, months);
    assert.strictEqual(BR.runBaseline(ctx, cfg, months, res), res.SPY, 'an already computed SPY result must be reused');
    const base = BR.runBaseline(ctx, cfg, months, { TLT: res.TLT });
    assert.strictEqual(base.score, res.SPY.score, 'the baseline must not depend on whether SPY was selected');
    for (const k of ['TLT', 'QQQ']) {
      const c = QS.compare(res[k], base), sum = c.axes.reduce((a, x) => a + x.pts, 0);
      assert.ok(Math.abs(sum - c.diff) < 0.11, k + ' axis gaps ' + sum + ' vs total ' + c.diff);
      assert.ok(c.best.pts === Math.max(...c.axes.map(x => x.pts)) && c.worst.pts === Math.min(...c.axes.map(x => x.pts)));
    }
    assert.strictEqual(QS.compare(res.TLT, null), null);
    const noSpy = { ...ctx, prices: { ...ctx.prices, SPY: undefined } };
    assert.strictEqual(BR.runBaseline(noSpy, cfg, months, {}), null, 'no SPY prices: no baseline instead of a crash');

    // (2) 공통 난수: 같은 구성이면 이름·리밸런싱 표기가 달라도 몬테카를로 결과가 같음
    const mcOf = (r) => [r.monteCarlo.p5, r.monteCarlo.p50, r.monteCarlo.lossProb];
    assert.deepStrictEqual(mcOf(res['[MIX] same']), mcOf(res.SPY));

    // (3) 전반·후반: 월 경계에서 이어지고, 절반이 2년 미만이면 계산하지 않음, 취소 가능
    const half = await BR.halfScores(specs.slice(2), ctx, cfg);
    const [[a0, a1], [b0, b1]] = half.ranges;
    assert.ok(a0 === ctx.dates[ctx.s] && b1 === ctx.dates[ctx.e] && ctx.dates.indexOf(b0) === ctx.dates.indexOf(a1) + 1 && a1.slice(0, 7) !== b0.slice(0, 7), JSON.stringify(half.ranges));
    ['TLT', 'QQQ'].forEach(k => assert.ok(half.scores[k].length === 2 && half.scores[k].every(v => v >= 0 && v <= 100)));
    assert.ok(half.scores.TLT[0] > half.scores.TLT[1] + 10, 'TLT did far better in 2018~2020 than in 2021~2023');
    assert.strictEqual(await BR.halfScores(specs, ctx, cfg, { isCancelled: () => true }), null);
    const short = { ...ctx, e: E.QuantUtils.lastIndexLE(ctx.dates, '2021-06-31') };
    assert.strictEqual(await BR.halfScores(specs, short, cfg), null);

    // (4) 화면: 총점 구간이 아니라 축별 차이로 해설, 전후반 표
    const envS = makeEnv(), US = envS.E.UIController;
    US.renderSummaryTableBody = US.renderSummaryTableBody.bind(US);
    US.currentResults = res; US.currentDates = ctx.dates.slice(ctx.s, ctx.e + 1); US.currentConfig = cfg; US.baseline = res.SPY;
    US.runInputs = { specs, ctx, config: cfg, periodMonths: months };
    envS.getEl('scoreTickerSelect').value = 'TLT';
    US.renderScoreBreakdownView();
    const exp = envS.getEl('scoreExplanationBox').innerHTML;
    assert.ok(exp.includes('SPY(' + res.SPY.score + '점)') && exp.includes('낮습니다') && exp.includes('가장 뒤진 축은'), exp);
    assert.ok(!/올라운더|우수 성장형|중위권 균형형|채권·현금 배분으로 보완/.test(uiSrc), 'the generic advice by total score must be gone');
    assert.ok(envS.getEl('scoreCardsGrid').innerHTML.includes('%p</span>') && !/undefined|NaN/.test(envS.getEl('scoreCardsGrid').innerHTML + exp));
    for (let i = 0; i < 200 && !US.runInputs.half; i++) await new Promise(r => setTimeout(r, 20));
    const stab = envS.getEl('scoreStabilityBox').innerHTML;
    assert.ok(stab.includes('전반 2018-01~') && stab.includes('위)') && !/undefined|NaN|__RHO__/.test(stab), stab.slice(0, 300));
    envS.getEl('scoreTickerSelect').value = 'SPY'; US.renderScoreBreakdownView();
    assert.ok(envS.getEl('scoreExplanationBox').innerHTML.includes('비교 기준'));
    US.renderSummaryTableBody(res);
    const tb = envS.getEl('summaryTableBody').innerHTML;
    assert.ok(tb.includes('SPY 대비 ') && tb.includes('비교 기준'));
    US.exportResultsToCSV();
    const csv = envS.getLastCsv().rows, col = csv[0].indexOf('SPY대비점수');
    assert.ok(col === csv[0].length - 5 && csv.every(r => r.length === csv[0].length) && csv.find(r => r[0] === 'SPY')[col] === '0.0');
    US.baseline = null; US.renderScoreBreakdownView();
    assert.ok(!/undefined|NaN/.test(envS.getEl('scoreCardsGrid').innerHTML));
    US.clearResultsUI('x');
    assert.ok(US.runInputs === null && US.baseline === null && envS.getEl('scoreStabilityBox').innerHTML === '');

    // (5) 타이밍 문구: 점수 방향만으로 '공포 심화'·'안정화'를 붙이지 않음
    const tier = (k) => MTE.TIERS.find(t => t.key === k);
    const tr = (d, idx, k, score, o = {}) => MTE.trendFor(d, idx, { tier: tier(k), score, isOverheated: false, isStructuralBear: false, bearW: 0, ...o }).label;
    assert.strictEqual(tr(6, -4, 'strong_buy', 75), '공포 심화 중');
    assert.strictEqual(tr(6, -2, 'buy', 63), '조정 진행 중', 'a pullback without panic is not deepening fear');
    assert.strictEqual(tr(-6, 3, 'buy', 63), '반등으로 안정화 중');
    assert.ok(!tr(-6, 0.3, 'strong_buy', 74).includes('반등'), 'a 0.3% rise is not a rebound');
    assert.strictEqual(tr(-6, -3, 'neutral', 50, { bearW: 0.6, isStructuralBear: true }), '약세 신호 강화 중', 'a falling market must not be labelled as stabilising');
    assert.strictEqual(tr(-6, 3, 'caution', 40, { isOverheated: true }), '과열 심화 중');
    assert.strictEqual(tr(1, 9, 'neutral', 50), '점수 보합');
    assert.strictEqual(tr(null, null, 'neutral', 50), '추세 데이터 부족');
    const st = (k, o) => MTE.stateTextFor({ tier: tier(k), above200Cnt: 2, isCapitulation: false, isStructuralBear: false, isOverheated: false, reasonCode: '', dd252: -20, ...o });
    assert.ok(st('strong_buy', { volShock: true }).includes('큰 낙폭') && !st('strong_buy', { volShock: true, dd252: -10.3 }).includes('큰 낙폭') && st('strong_buy', { volShock: true, dd252: -10.3 }).includes('-10.3%'));
    assert.ok(st('neutral', {}).includes('뚜렷한 과열·공포 신호가 없는') && st('neutral', { isOverheated: true }).includes('과열 지표가 일부') && st('neutral', { isStructuralBear: true }).includes('약세 추세 신호'));

    // (6) 47점 미만 원인 분리: 비중첩·표본 구간 일치, 화면 표시
    // 원인 분리는 등급(±2점 완충 적용)이 아니라 점수 47점 미만을 기준으로 하므로 점수로 직접 센다
    const scored = [], sAt = MTE.scoreAt;
    MTE.scoreAt = function (i, ...a) { const o = sAt.call(this, i, ...a); scored[i] = o; return o; };
    let td;
    try { td = await MTE.analyze({ offlineOnly: true }); } finally { MTE.scoreAt = sAt; }
    const low = scored.filter((o, i) => o && i >= 260 && i <= scored.length - 253 && o.score < 47).length;
    const [oh, bk] = td.causeStats;
    assert.ok(oh.key === 'overheated' && bk.key === 'bear_knife' && oh.count > 0 && bk.count > 0 && oh.count + bk.count <= low && low - oh.count - bk.count < low * 0.05);
    td.causeStats.forEach(c => assert.ok(isFinite(c.mean1y) && c.vsRest && c.vsRest.pAdj >= c.vsRest.p && c.wait.trials > 0));
    assert.strictEqual(oh.wait.trials + bk.wait.trials <= td.waitAnalysis.trials, true);
    assert.strictEqual(td.current.cause === null, !(td.current.score < 47 && ['overheated', 'bear_knife'].includes(td.current.reasonCode)));

    // (7) 월 적립 규칙: 미래 정보 없음(당일 점수는 쓰지 않음), 평탄한 시장이면 차이 0, 오르는 시장이면 예비금이 손해
    const nD = 260 + 252 * 14, dts = [];
    for (let ms = Date.UTC(2000, 0, 3); dts.length < nD; ms += 86400000) { const d = new Date(ms); if (d.getUTCDay() % 6) dts.push(d.toISOString().slice(0, 10)); }
    const mk = (g) => Float64Array.from({ length: nD }, (_, i) => Math.pow(1 + g, i)), flat = mk(0), up = mk(0.0004);
    const first = (i) => i > 0 && dts[i].slice(0, 7) !== dts[i - 1].slice(0, 7);
    const run = (scores, px) => MTE.contributionRules({ dates: dts, scores, spTR: px, ndxTR: px, cashIdx: flat }).rules;
    const alt = dts.map((_, i) => (i % 40 < 20 ? 30 : 80));
    run(alt, flat).forEach(r => assert.ok(Math.abs(r.mean) < 1e-9 && Math.abs(r.full) < 1e-9, r.key));
    run(dts.map(() => 50), up).forEach(r => assert.ok(r.key === 'wait_low' ? Math.abs(r.mean) < 1e-9 : r.max < 0, r.key + ' ' + r.mean));
    const rnd = dts.map((_, i) => 50 + 40 * Math.sin(i / 17)), tampered = rnd.map((v, i) => (first(i) ? 99 - v : v));
    assert.deepStrictEqual(JSON.stringify(run(tampered, up)), JSON.stringify(run(rnd, up)), 'the score of the deposit day itself must not be used');
    assert.ok(td.contribution.rules.length === 3 && td.contribution.windows > 300 && td.contribution.independent < 6);
    assert.strictEqual(MTE.contributionRules({ dates: dts.slice(0, 2700), scores: rnd, spTR: up, ndxTR: up, cashIdx: flat }), null);

    // (8) 모든 등급·원인 조합에서 화면이 깨지지 않음
    US.timingData = td; US.renderMarketTiming();
    for (const id of ['timingCauseBox', 'timingDcaBox', 'timingVerdictBox']) assert.ok(envS.getEl(id).innerHTML.length > 200 && !/undefined|NaN/.test(envS.getEl(id).innerHTML), id);
    US.timingData = { ...td, current: { ...td.current, cause: 'bear_knife' } }; US.renderMarketTiming();
    assert.ok(envS.getEl('timingVerdictBox').innerHTML.includes('약세형') && envS.getEl('timingCauseBox').innerHTML.includes('◀ 현재'));
    US.timingData = { available: false, error: 'x' }; US.renderMarketTiming();
    assert.ok(envS.getEl('timingCauseBox').innerHTML === '' && envS.getEl('timingDcaBox').innerHTML === '');
    for (const id of ['timingCauseBox', 'timingDcaBox', 'scoreStabilityBox']) assert.ok(html.includes('id="' + id + '"'), id);
  });

  // 20. v19.0 회귀: 하위점수·정보비율 이동, 점수 차이의 표본 오차, 등급 완충, 3개월 하락 위험 눈금, 이름 변경
  await check('v19.0: sub-scores & IR placement, bootstrap error of the score gap, tier buffer, 3-month drawdown risk gauge, honest naming', async () => {
    const QS = E.QuantScoreEngine, BR = E.BacktestRunner, MTE = E.MarketTimingEngine;
    // (1) 채점 구조: 정보비율은 ①축에만, ④축은 CVaR 에만 반응, 총점 = 0.65 수익·효율 + 0.35 위험 방어
    const mk = (o = {}) => QS.calculate({ annualizedXIRR: 10, sortino: 0.8, omegaExcess: 1.1, painRatio: 2, ulcerIndex: 9, cvar95: 2.5, twrMdd: -30, informationRatio: 0, volAnn: 18, rfXirr: 3, ff: { alpha: 1, factorDetails: { Alpha: { tStat: 1 } } }, monteCarlo: { p50: 1, lossProb: 4, p5Xirr: 3 }, ...o }, 240, 3);
    const b0 = mk(), ax = (r) => Object.fromEntries(r.axes.map(a => [a.key, a.ratio]));
    const irUp = ax(mk({ informationRatio: 1 })), cv = ax(mk({ cvar95: 5 })), a0 = ax(b0);
    assert.ok(irUp.return > a0.return && irUp.tail === a0.tail && irUp.efficiency === a0.efficiency, 'the information ratio belongs to the return axis only');
    assert.ok(cv.tail < a0.tail && cv.return === a0.return && cv.pain === a0.pain);
    assert.strictEqual(ax(mk({ cvar95: 0.4 })).tail, 1);
    assert.ok(ax(mk({ annualizedXIRR: 90, informationRatio: 9, ff: { alpha: 50, factorDetails: { Alpha: { tStat: 9 } } } })).return <= 1);
    for (const r of [b0, mk({ cvar95: 6, twrMdd: -70, ulcerIndex: 35 }), mk({ annualizedXIRR: -4 })]) assert.ok(Math.abs(0.65 * r.sub.earn + 0.35 * r.sub.guard - r.rawTotal) < 0.11, JSON.stringify(r.sub) + r.rawTotal);
    const noMc = mk({ monteCarlo: { active: false, p50: 0 } });
    assert.ok(noMc.sub.earn > 0 && Math.abs((0.5 * noMc.sub.earn + 0.35 * noMc.sub.guard) / 0.85 - noMc.rawTotal) < 0.11, 'sub-scores must follow the effective weights when an axis is off');
    assert.strictEqual(Object.values(QS.GROUPS).flatMap(g => [...g.axes]).sort().join(), b0.axes.map(a => a.key).sort().join());

    // (2) 점수 차이 판정
    assert.deepStrictEqual([[5, 9], [-5, 9], [12, 9], [-12, 9], [5, null], [5, 0]].map(([d, b]) => QS.gapVerdict(d, b)), ['tie', 'tie', 'above', 'below', null, null]);

    // (3) 표본 오차: 재현 가능, SPY 와 같은 구성이면 0, 상관이 낮은 자산일수록 큼, 짧은 기간·취소는 null
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const l = await E.DataPipeline.load(['SPY', 'QQQ', 'TLT'], 2016, 2023, { offlineOnly: true });
    const cal = E.CalendarBuilder.build(l.raw, ['SPY', 'QQQ', 'TLT'], '2016-01-01');
    const ctx = BR.buildContext(cal.dates, E.MultiFactorSynthesisEngine.process(l.raw, cal.dates), l.fx, 0, E.QuantUtils.lastIndexLE(cal.dates, '2023-12-31'));
    const months = QS.calculatePeriodMonths('2016-01', '2023-12');
    const sp1 = (key, allocations, isMix = false) => ({ key, name: key, allocations, rebalanceFreq: 'none', isMix });
    const specs = [sp1('SPY', { SPY: 100 }), sp1('[MIX] same', { SPY: 100 }, true), sp1('QQQ', { QQQ: 100 }), sp1('TLT', { TLT: 100 })];
    const before = ctx.prices.TLT.slice();
    let prog = 0;
    const u = await BR.scoreUncertainty(specs, ctx, cfg, months, { reps: 12, onProgress: v => { prog = v; } });
    const u2 = await BR.scoreUncertainty(specs.slice(2), ctx, cfg, months, { reps: 12 });
    assert.ok(prog === 1 && u.reps === 12 && u.byKey.SPY.band === 0 && u.byKey.SPY.levelSe > 1);
    assert.strictEqual(u.byKey.TLT.band, u2.byKey.TLT.band, 'the error must not depend on which other strategies were selected');
    assert.ok(u.byKey['[MIX] same'].band < 1e-9, 'the same holding resampled on the same history has no gap');
    assert.ok(u.byKey.QQQ.band > 1 && u.byKey.TLT.band > u.byKey.QQQ.band, JSON.stringify(u.byKey));
    assert.ok(ctx.prices.TLT.every((v, i) => v === before[i]), 'resampling must not modify the original prices');
    assert.strictEqual(await BR.scoreUncertainty(specs, ctx, cfg, 24), null);
    assert.strictEqual(await BR.scoreUncertainty(specs, ctx, cfg, months, { isCancelled: () => true }), null);

    // (4) 화면: 오차 안쪽이면 '우열을 말할 수 없습니다', 색을 칠하지 않음. 오차를 넘는 차이만 높음/낮음
    const envS = makeEnv(), US = envS.E.UIController, el = (id) => envS.getEl(id);
    const res = await BR.runAll(specs, ctx, cfg, months);
    US.currentResults = res; US.currentDates = ctx.dates.slice(ctx.s, ctx.e + 1); US.currentConfig = cfg; US.baseline = res.SPY;
    US.runInputs = { specs, ctx, config: cfg, periodMonths: months, half: null };
    US.runInputs.uncertaintyPending = true;
    el('scoreTickerSelect').value = 'TLT';
    US.renderScoreBreakdownView(); US.renderSummaryTableBody(res);
    assert.ok(el('scoreErrorBox').innerHTML.includes('계산 중') && el('scoreExplanationBox').innerHTML.includes('계산하고 있습니다'));
    const gapTag = (k) => US.vsBaselineTag(res[k]);
    assert.ok(!/emerald|rose/.test(gapTag('TLT')) && !gapTag('TLT').includes('±'), 'no colour before the error is known');
    US.runInputs.uncertainty = { reps: 80, blockDays: 126, byKey: { TLT: { band: 99 }, QQQ: { band: 0.01 }, SPY: { band: 0 } } };
    US.renderScoreBreakdownView(); US.renderSummaryTableBody(res);
    assert.ok(el('scoreExplanationBox').innerHTML.includes('우열을 말할 수 없습니다') && el('scoreErrorBox').innerHTML.includes('구분 불가') && el('scoreErrorBox').innerHTML.includes('80번'));
    assert.ok(gapTag('TLT').includes('±99') && !/emerald|rose/.test(gapTag('TLT')) && /emerald|rose/.test(gapTag('QQQ')));
    const htmlS = el('scoreExplanationBox').innerHTML + el('scoreErrorBox').innerHTML + el('scoreCardsGrid').innerHTML + el('summaryTableBody').innerHTML;
    assert.ok(htmlS.includes('수익·효율') && htmlS.includes('위험 방어') && !/undefined|NaN/.test(htmlS));
    US.exportResultsToCSV();
    const csv = envS.getLastCsv().rows, row = csv.find(r => r[0] === 'TLT');
    assert.deepStrictEqual([...csv[0].slice(-5)], ['SPY대비점수', 'SPY대비오차(95%)', '수익효율점수', '위험방어점수', 'SPY대비판정']);
    assert.ok(row[row.length - 4] === '99.0' && Number(row[row.length - 2]) === res.TLT.scoreBreakdown.sub.guard && row[row.length - 1] === '구분 불가');
    US.runInputs.uncertainty = null; US.renderScoreBreakdownView();
    assert.ok(el('scoreErrorBox').innerHTML.includes('우열로 읽지 마세요') && el('scoreExplanationBox').innerHTML.includes('우열로 읽지 마세요'));
    US.clearResultsUI('x');
    assert.strictEqual(el('scoreErrorBox').innerHTML, '');
    assert.ok(!/1점 안쪽 차이는/.test(uiSrc), 'the old wording understated the sampling error');

    // (5) 등급 완충: 경계를 2점 넘어서야 바뀌고, 완충으로 유지된 등급은 항상 경계 ±2점 안
    const T = (k) => MTE.TIERS.find(x => x.key === k), nx = (s, k) => MTE.tierWithBuffer(s, k ? T(k) : null).key;
    assert.deepStrictEqual([nx(61.9, 'neutral'), nx(62, 'neutral'), nx(58, 'buy'), nx(57.9, 'buy'), nx(80, 'avoid'), nx(20, 'strong_buy'), nx(61, null)], ['neutral', 'buy', 'buy', 'neutral', 'strong_buy', 'avoid', 'buy']);
    const objs = [], orig = MTE.scoreAt;
    MTE.scoreAt = function (i, ...a) { const o = orig.call(this, i, ...a); objs.push(o); return o; };
    let td;
    try { td = await MTE.analyze({ offlineOnly: true }); } finally { MTE.scoreAt = orig; }
    let flips = 0, rawFlips = 0, held = 0;
    objs.forEach((o, i) => {
      const raw = MTE.tierOf(o.score), k = MTE.TIERS.indexOf(o.tier);
      assert.ok(o.score >= o.tier.min - 2 && (k === 0 || o.score < MTE.TIERS[k - 1].min + 2), o.score + ' ' + o.tier.key);
      if (raw !== o.tier) held++;
      if (i) { if (o.tier !== objs[i - 1].tier) flips++; if (raw !== MTE.tierOf(objs[i - 1].score)) rawFlips++; }
    });
    assert.ok(held > 0 && flips < rawFlips * 0.75, 'the buffer must remove quick reversals: ' + flips + ' vs ' + rawFlips);
    const stb = td.current.stability;
    assert.ok(stb.buffer === 2 && (stb.lowerBound === null || stb.lowerBound === td.current.tier.min - 2) && (stb.heldFrom === null) === (MTE.tierOf(td.current.score) === td.current.tier));
    assert.strictEqual(MTE.stateTextFor({ tier: T('caution'), above200Cnt: 2, isOverheated: true, isStructuralBear: false, reasonCode: 'normal_uptrend' }), '과열이 진행 중인 국면');

    // (6) 하락 위험 눈금: 직접 센 값과 일치, 뒤쪽 자료를 잘라도 그날의 단계가 같음(미래 정보 없음), 자료가 짧으면 null
    const nD = 4200, dts = Array.from({ length: nD }, (_, i) => new Date(Date.UTC(1990, 0, 1 + i)).toISOString().slice(0, 10));
    let sd = 7; const rnd = () => { sd = (sd * 1103515245 + 12345) % 2147483648; return sd / 2147483648; };
    const px = new Float64Array(nD).fill(100), rv = new Float64Array(nD).fill(15);
    for (let i = 1; i < nD; i++) { const hot = Math.floor(i / 300) % 2 === 1, z = rnd() + rnd() + rnd() - 1.5; px[i] = px[i - 1] * (1 + z * (hot ? 0.05 : 0.01)); rv[i] = 0.95 * rv[i - 1] + 0.05 * (hot ? 40 : 10) + rnd(); }
    const rk = MTE.riskOutlook({ dates: dts, spTR: px, ndxTR: px, rv });
    const lo = 260 + 756, hi = nD - 64, cnt = [0, 0, 0, 0, 0]; let hits = 0;
    const levelAt = (i) => { let c = 0; for (let k = 260; k <= i; k++) if (rv[k] <= rv[i]) c++; return Math.min(4, Math.ceil(c / (i - 259) * 5 - 1e-12) - 1); };
    for (let i = lo; i <= hi; i++) { cnt[levelAt(i)]++; let m = 0; for (let k = 1; k <= 63; k++) m = Math.min(m, px[i + k] / px[i] - 1); if (m * 100 <= -10) hits++; }
    assert.deepStrictEqual([...rk.levels.map(x => x.days)], cnt);
    assert.ok(Math.abs(rk.all.dropPct - hits / (hi - lo + 1) * 100) < 1e-9 && rk.all.days === hi - lo + 1);
    const cutN = 3900, ck = MTE.riskOutlook({ dates: dts.slice(0, cutN), spTR: px.slice(0, cutN), ndxTR: px.slice(0, cutN), rv: rv.slice(0, cutN) });
    assert.strictEqual(ck.current.level, levelAt(cutN - 1));
    assert.strictEqual(MTE.riskOutlook({ dates: dts.slice(0, 2000), spTR: px.slice(0, 2000), ndxTR: px.slice(0, 2000), rv: rv.slice(0, 2000) }), null);
    td.risk.levels.forEach(x => assert.ok(x.days > 0 && x.ci[0] >= 0 && x.ci[1] <= 100 && x.vsRest.pAdj >= x.vsRest.p));

    // (7) 화면: 다섯 단계 모두 표시, 이름에서 '투입 타이밍' 제거
    for (let k = 0; k < 5; k++) {
      US.timingData = { ...td, risk: { ...td.risk, current: { ...td.risk.current, level: k, pct: 20 * k + 10 } } };
      US.renderMarketTiming();
      const v = el('timingVerdictBox').innerHTML, r = el('timingRiskBox').innerHTML;
      assert.ok(v.includes('앞으로 3개월 하락 위험') && v.includes(MTE.RISK_LEVELS[k].label) && r.includes('◀ 현재') && !/undefined|NaN/.test(v + r), 'level ' + k);
      assert.ok(el('timingHeaderBadge').textContent.includes('3개월 하락 위험 ' + MTE.RISK_LEVELS[k].label));
    }
    US.timingData = { ...td, risk: null }; US.renderMarketTiming();
    assert.ok(el('timingRiskBox').innerHTML === '' && !el('timingVerdictBox').innerHTML.includes('하락 위험'));
    for (const [n, s] of [['html', html], ['ui', uiSrc]]) assert.ok(!/투입 타이밍|타이밍 점수/.test(s), n + ' must not call a state score a timing score');
    for (const id of ['timingRiskBox', 'scoreErrorBox']) assert.ok(html.includes('id="' + id + '"'), id);
  });

  // 21. v19.1 회귀: 늦게 시작하는 시세의 오차 계산, 여러 전략 비교 보정, 완충 구간 설명, 새해 배당률 표, 설정 변경 안내
  await check('v19.1: late first quote in the bootstrap, Holm-adjusted score verdicts, wording inside the tier buffer, new-year dividend table, stale-settings hint', async () => {
    const QS = E.QuantScoreEngine, BR = E.BacktestRunner, MTE = E.MarketTimingEngine, QU = E.QuantUtils;
    // (1) 달력 첫날에 시세가 없는 종목: 날짜를 섞지 않은 '재추출'은 원래 결과와 같아야 한다 (v19.0 은 수익 0% 로 계산)
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const keys = ['삼성전자', '현대차', 'SPY'];
    const l = await E.DataPipeline.load(keys, 2000, 2005, { offlineOnly: true });
    const cal = E.CalendarBuilder.build(l.raw, keys, '2000-01-01');
    const ctx = BR.buildContext(cal.dates, E.MultiFactorSynthesisEngine.process(l.raw, cal.dates), l.fx, 0, QU.lastIndexLE(cal.dates, '2005-12-31'));
    assert.ok(!(ctx.prices['삼성전자'][ctx.s] > 0) && ctx.prices['SPY'][ctx.s] > 0, 'premise: the Korean stock has no quote on the first calendar day');
    const months = QS.calculatePeriodMonths('2000-01', '2005-12');
    const specs = keys.map(k => ({ key: k, name: k, allocations: { [k]: 100 }, rebalanceFreq: 'none', isMix: false }));
    const got = {}, az = BR.analyzeSim, mb = QU.mulberry32, hs = QU.hashString;
    let boot = false;
    QU.hashString = (x) => { boot = String(x).startsWith('score-boot'); return hs.call(QU, x); };
    QU.mulberry32 = (seed) => { if (!boot) return mb.call(QU, seed); boot = false; let first = true; return () => { if (first) { first = false; return 0; } return 0.999999; }; };
    BR.analyzeSim = function (spec, sim, c2, ...a) { const x = az.call(this, spec, sim, c2, ...a); if (c2 !== ctx) got[spec.key] = x; return x; };
    try { await BR.scoreUncertainty(specs, ctx, cfg, months, { reps: 1 }); } finally { BR.analyzeSim = az; QU.mulberry32 = mb; QU.hashString = hs; }
    for (const sp of specs) {
      const sim = E.PortfolioSimulator.run(sp, ctx, cfg, ctx.s, ctx.e);
      assert.ok(got[sp.key] && Math.abs(got[sp.key].finalVal / sim.finalVal - 1) < 1e-9, sp.key + ': the unshuffled resample must reproduce the real path');
    }
    assert.ok(got['삼성전자'].annualizedXIRR > 1);

    // (2) 여러 전략을 함께 비교: 개별 오차는 넘지만 Holm 보정 후 남지 않으면 '약한 차이'
    const gv = QS.gapVerdicts([{ key: 'a', diff: -40, band: 15 }, { key: 'b', diff: 10.5, band: 10 }, { key: 'c', diff: 2, band: 10 }, { key: 'd', diff: 3, band: null }, { key: 'e', diff: NaN, band: 5 }]);
    assert.deepStrictEqual(Object.keys(gv).sort(), ['a', 'b', 'c']);
    assert.ok(gv.a.verdict === 'below' && !gv.a.weak && gv.b.verdict === 'above' && gv.b.weak && gv.c.verdict === 'tie' && !gv.c.weak && gv.a.family === 3);
    const one = QS.gapVerdicts([{ key: 'b', diff: 10.5, band: 10 }]);
    assert.ok(one.b.verdict === 'above' && !one.b.weak, 'a single comparison needs no adjustment');
    const envV = makeEnv(), U = envV.E.UIController, el = (id) => envV.getEl(id);
    const res = await BR.runAll(specs, ctx, cfg, months);
    U.currentResults = res; U.baseline = res.SPY; U.currentDates = ctx.dates.slice(ctx.s, ctx.e + 1); U.currentConfig = cfg;
    const dH = Math.abs(res['현대차'].score - res.SPY.score);
    U.runInputs = { specs, ctx, config: cfg, periodMonths: months, half: null, uncertainty: { reps: 80, blockDays: 126, byKey: { '삼성전자': { band: 999 }, '현대차': { band: dH / 1.05 }, SPY: { band: 0 } } } };
    el('scoreTickerSelect').value = '현대차';
    U.renderScoreBreakdownView();
    assert.ok(dH > 0 && el('scoreErrorBox').innerHTML.includes('약한 차이') && el('scoreExplanationBox').innerHTML.includes('우연일 수 있는 차이'), 'a marginal gap among two comparisons must be shown as weak');
    assert.ok(!/emerald|rose/.test(U.vsBaselineTag(res['현대차'])), 'weak gaps are not coloured');
    U.runInputs.uncertainty = { reps: 80, blockDays: 126, byKey: { '삼성전자': { band: 999 }, '현대차': { band: dH / 5 }, SPY: { band: 0 } } };
    U.renderScoreBreakdownView();
    assert.ok(/emerald|rose/.test(U.vsBaselineTag(res['현대차'])) && !el('scoreErrorBox').innerHTML.includes('text-amber-300">약한'), 'a new error result must refresh the cached verdicts');
    U.exportResultsToCSV();
    assert.ok(!envV.toasts.slice(-1)[0].msg.includes('SPY대비판정'));
    U.runInputs.uncertainty = undefined;
    U.exportResultsToCSV();
    assert.ok(envV.toasts.slice(-1)[0].msg.includes('SPY대비판정'), 'blank CSV columns must be explained');

    // (3) 완충으로 과열·약세 등급이 유지되는 47~49점의 설명, 두 신호가 모두 꺼진 날의 설명
    const C = MTE.TIERS.find(x => x.key === 'caution'), N = MTE.TIERS.find(x => x.key === 'neutral');
    assert.strictEqual(MTE.trendFor(5, -2, { tier: C, score: 48, isOverheated: true }).label, '과열 완화 중');
    assert.strictEqual(MTE.trendFor(5, -2, { tier: N, score: 48, isOverheated: true }).label, '조정 진행 중');
    assert.ok(MTE.stateTextFor({ tier: C, isOverheated: false, isStructuralBear: false }).includes('뚜렷한 과열·약세 신호는 없는'));
    const orig = MTE.scoreAt, objs = [];
    MTE.scoreAt = function (i, ...a) { const o = orig.call(this, i, ...a); objs.push(o); return o; };
    try { await MTE.analyze({ offlineOnly: true }); } finally { MTE.scoreAt = orig; }
    const outside = MTE.TIERS.map(x => { const d = objs.filter(o => o.tier === x); return d.filter(o => MTE.tierOf(o.score) !== x).length / d.length * 100; });
    assert.ok(outside.every(v => v > 2.5 && v < 18) && uiSrc.includes('약 5~14%'), 'share of days outside the printed range: ' + outside.map(v => v.toFixed(1)));

    // (4) 새해 첫 자료: 배당률 표에 없는 해를 옛 기본값 1.8% 로 채우지 않음
    assert.ok(!/DIV_YIELD_BY_YEAR\[/.test(engSrc), 'year tables must be read through yearTableValue');

    // (5) 설정을 바꾸고 실행하지 않은 동안만 안내, 되돌리면 사라짐
    const set = { startMonth: '2000-01', endMonth: '2005-12', investMode: 'dca', monthlyKrw: '500000', lumpSumKrw: '1', taxMode: 'fifo', fxSpread: '0.0005', brokerFee: '0.0025' };
    Object.entries(set).forEach(([k, v]) => { el(k).value = v; });
    el('taxHarvestToggle').checked = true;
    U.selectedTickers = ['QQQ', 'SPY'];
    U.ranSignature = U.settingsSignature();
    const hidden = () => { U.updateStaleHint(); return el('staleHint').classList.contains('hidden'); };
    assert.ok(hidden());
    el('lumpSumKrw').value = '999'; assert.ok(hidden(), 'an unused input must not trigger the hint');
    U.selectedTickers = ['SPY', 'QQQ']; assert.ok(hidden(), 'the order of tickers does not matter');
    el('brokerFee').value = '0.001'; assert.ok(!hidden());
    el('runBtn').disabled = true; assert.ok(hidden(), 'no hint while a run is in progress');
    el('runBtn').disabled = false; el('brokerFee').value = '0.0025'; assert.ok(hidden());
    el('startMonth').value = '2001-01'; assert.ok(!hidden());
    U.clearResultsUI('x'); assert.ok(hidden(), 'no results, no hint');
    // (6) 최신 시세 없이 달이 넘어가도 자료가 있는 달까지만 표본 기간으로 센다
    const envY = makeEnv(), UY = envY.E.UIController, lastD = Object.keys(envY.E.EMBEDDED_OFFLINE_MARKET_DB.prices.SPY).sort().pop();
    const later = Date.UTC(+lastD.slice(0, 4), +lastD.slice(5, 7), 15), ym = new Date(later).toISOString().slice(0, 7), st = String(+lastD.slice(0, 4) - 2) + '-06';
    envY.sandbox.Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(later); } static now() { return later; } };
    Object.entries({ ...set, startMonth: st, endMonth: ym }).forEach(([k, v]) => { envY.getEl(k).value = v; });
    envY.getEl('taxHarvestToggle').checked = true;
    envY.E.MixStore.list = []; UY.selectedTickers = ['SPY'];
    await UY.runBacktest();
    assert.ok(ym > lastD.slice(0, 7) && envY.getEl('endMonth').value === ym && UY.currentResults?.SPY.score > 0);
    assert.strictEqual(UY.runInputs.periodMonths, QS.calculatePeriodMonths(st, lastD.slice(0, 7)), 'months without data must not count towards the sample length');
    assert.ok(html.includes('id="staleHint"') && html.indexOf('id="staleHint"') < html.indexOf('id="summaryCards"'));
  });

  // 22. v19.2 회귀: 백필 정밀화 — IWM 추정식, 반도체 배당률·SOXL 비용, 유사 지수·전체시장 분류, 잔차 추출 안정성, 배당 누락 안내
  await check('v19.2: backfill accuracy (IWM 3-factor, SOX dividends, SOXL cost), proxy/replica classification, stable residual draw, dividend-gap notice', async () => {
    const MS = E.MultiFactorSynthesisEngine;
    const holdout = async (k, cut, end = '9999') => {
      const l = await E.DataPipeline.load([k, 'SPY'], 1985, 2026, { offlineOnly: true });
      const { dates } = E.CalendarBuilder.build(l.raw, [k], '1985-01-01');
      const keep = (m) => new Map([...m].filter(([d]) => d >= cut));
      const real = MS.process(l.raw, dates), mod = MS.process({ ...l.raw, [k]: { ...l.raw[k], priceMap: keep(l.raw[k].priceMap), divMap: keep(l.raw[k].divMap) } }, dates);
      const tr = (q, i) => (q.prices[k][i] + q.divs[k][i]) / q.prices[k][i - 1] - 1, mo = new Map();
      let a = 1, b = 1, n = 0;
      for (let i = real.firstReal[k] + 1; i <= mod.firstReal[k] && dates[i] <= end; i++) {
        const u = tr(real, i), v = tr(mod, i), ym = dates[i].slice(0, 7), m = mo.get(ym) || [1, 1];
        a *= 1 + u; b *= 1 + v; n++; m[0] *= 1 + u; m[1] *= 1 + v; mo.set(ym, m);
      }
      const d = [...mo.values()].map(([x, y]) => y - x), avg = d.reduce((s, x) => s + x, 0) / d.length;
      return { gap: (Math.pow(b, 252 / n) - Math.pow(a, 252 / n)) * 100, te: Math.sqrt(d.reduce((s, x) => s + (x - avg) ** 2, 0) / d.length * 12) * 100, info: mod.synthInfo[k] };
    };
    // (1) 실제 시세를 가리고 추정한 값이 실제와 맞는가
    const iwm = await holdout('IWM', '2013-01-01');
    assert.ok(iwm.te < 3.6 && Math.abs(iwm.gap) < 0.8 && iwm.info.betas.length === 3, `IWM te=${iwm.te.toFixed(2)} gap=${iwm.gap.toFixed(2)}`);
    const soxl = await holdout('SOXL', '2025-06-01', '2021-08-24');
    assert.ok(Math.abs(soxl.gap) < 0.6, `SOXL gap=${soxl.gap.toFixed(2)}`);
    const vti = await holdout('VTI', '2014-01-01');
    assert.ok(vti.te < 1 && Math.abs(vti.gap) < 0.3, `VTI te=${vti.te.toFixed(2)} gap=${vti.gap.toFixed(2)}`);
    // (2) 배당률 표: 1990년대 반도체는 배당이 거의 없었고, S&P 500 은 총수익지수와의 차이와 같은 수준
    const sox = E.INDEX_DIVIDEND_YIELD['^SOX'], sp = E.INDEX_DIVIDEND_YIELD['^GSPC'];
    for (let y = 1994; y <= 2003; y++) assert.ok(sox(y) > 0 && sox(y) <= 0.004, 'SOX ' + y);
    assert.ok(sox(2013) > 0.015 && Math.abs(sp(1990) - 0.0365) < 0.001 && sp(2030) === sp(2026) && sox(2030) === sox(2026));
    // (3) 분류: 다른 지수로 대신한 SMH 는 순위 분리, 같은 시장을 담은 VTI 는 순위 대상
    const keys = ['SPY', 'SMH', 'VTI', 'IWM'];
    const l = await E.DataPipeline.load(keys, 1996, 2006, { offlineOnly: true });
    const { dates, calendar } = E.CalendarBuilder.build(l.raw, keys, '1996-01-01');
    const proc = MS.process(l.raw, dates), e = E.QuantUtils.lastIndexLE(dates, '2005-12-31');
    const ctx = E.BacktestRunner.buildContext(dates, proc, l.fx, 0, e);
    const cfg = { investConfig: { mode: 'dca', monthlyKrw: 500000 }, fxSpread: 0.0005, brokerFee: 0.0025, taxEnabled: true, taxHarvest: true };
    const res = await E.BacktestRunner.runAll(keys.map(t => ({ key: t, name: t, allocations: { [t]: 100 }, rebalanceFreq: 'none', isMix: false })), ctx, cfg, 120);
    assert.ok(res.SMH.rankEligible === false && res.SMH.synthByMethod.proxy_index > 0.4, 'SMH before 2000 follows a different index');
    assert.ok(res.VTI.rankEligible === true && res.VTI.synthRatio > 0.5 && res.VTI.factorSynthRatio === 0, 'VTI backfill is the total market itself');
    assert.strictEqual(res.IWM.rankEligible, false);
    assert.ok(E.UIController.modelSynthDesc(res.SMH).includes('유사 지수 대체') && !E.UIController.modelSynthDesc(res.SMH).includes('proxy_index'));
    assert.strictEqual(E.UIController.modelFreeStart(res.SMH), '2000-07');
    // (4) 안내: 유사 지수 설명과 배당 누락 구간 — 겹치는 기간에만
    const notice = (s0, e0) => { const ns = []; E.UIController.collectNotices(ns, { loaded: l, processed: proc, ctx, strategyAssets: keys, calendar, config: cfg, s: s0, e: e0, results: res }); return ns.map(x => x.text); };
    const all = notice(0, e), early = notice(0, E.QuantUtils.lastIndexLE(dates, '2000-05-31'));
    assert.ok(all.some(t => t.startsWith('[합성] SMH') && t.includes('비슷한 다른 지수로 대신 계산 (^SOX')) && all.some(t => t.startsWith('[합성] VTI') && t.includes('베타=[')));
    assert.ok(all.some(t => t.startsWith('[배당] SMH: 원본 시세의 2000-06 ~ 2011-12')) && !early.some(t => t.startsWith('[배당]')));
    // (5) 팩터 자료가 두 달 줄어도 추정 경로가 거의 그대로 (이전에는 매번 새로 뽑혀 SPMO 최대 낙폭이 수 %p 바뀜)
    const path0 = async (cut) => {
      const env = makeEnv(), F = env.E.QUANT_FACTOR_DB;
      if (cut) { const n = F.dates.length - cut; for (const k of Object.keys(F)) if (Array.isArray(F[k])) F[k].length = n; F.meta.ffLast = F.meta.momLast = F.meta.mp6Last = F.dates[n - 1]; }
      const q = await env.E.DataPipeline.load(['SPMO', 'SPY'], 2000, 2026, { offlineOnly: true }), c = env.E.CalendarBuilder.build(q.raw, ['SPMO'], '2000-01-01');
      const p = env.E.MultiFactorSynthesisEngine.process(q.raw, c.dates), r = [];
      for (let i = 1; i < p.firstReal.SPMO; i++) r.push((p.prices.SPMO[i] + p.divs.SPMO[i]) / p.prices.SPMO[i - 1] - 1);
      return r;
    };
    const [p0, p1] = [await path0(0), await path0(42)];
    const dev = Math.sqrt(p0.reduce((s, v, i) => s + (v - p1[i]) ** 2, 0) / p0.length * 252) * 100;
    assert.ok(p0.length === p1.length && dev < 1.5, 'residual path must stay put when factor data grows: ' + dev.toFixed(2));
  });

  console.log(`\nALL ${passed} REPOSITORY TESTS PASSED (v19.2)!`);
})().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});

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

function makeEnv({ withIndexedDB = false, idbThrow = false, fetchImpl = null } = {}) {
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
  for (const f of ['offline_market_db.js', 'quant_factor_db.js', 'quant_engine.js', 'quant_ui.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  const E = vm.runInContext(`({
    GLOBAL_QUANT_CONFIG, TICKER_UNIVERSE, FACTOR_MODELS, INDEX_DIVIDEND_YIELD,
    QuantUtils, HistoricalInterestRates, QuantDataCache, MarketDataFetcher,
    YahooFinanceFetcher, DataPipeline, CalendarBuilder, MultiFactorSynthesisEngine,
    PortfolioSimulator, BacktestRunner, MonteCarloEngine, QuantScoreEngine,
    PortfolioOptimizerEngine, MarketTimingEngine, XIRRSolver, ToastNotifier,
    UIController, MixStore, EMBEDDED_OFFLINE_MARKET_DB, QUANT_FACTOR_DB, PriceSeriesNormalizer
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
    for (const t of td.tierStats) {
      assert.strictEqual(t.nonOverlapDates.length, t.nonOverlapN);
      for (let k = 1; k < t.nonOverlapDates.length; k++) {
        assert.ok(E.QuantUtils.daysBetween(t.nonOverlapDates[k - 1], t.nonOverlapDates[k]) >= 350, `${t.key} non-overlap samples closer than 1y`);
      }
      if (t.nonOverlapN >= 2) assert.ok(t.nonOverlapCI[0] <= t.nonOverlap1y && t.nonOverlap1y <= t.nonOverlapCI[1]);
      assert.ok(LEVELS.has(t.evidence.level), t.evidence.level);
      if (t.vsRest) assert.ok(t.vsRest.p >= 0 && t.vsRest.p <= 1 && t.vsRest.lo <= t.vsRest.diff && t.vsRest.diff <= t.vsRest.hi);
      if (t.evidence.level === 'significant') assert.ok(t.vsRest.p < 0.05 && Math.sign(t.vsRest.diff) === t.expectDir);
    }
    const ev = td.evidence, ic = ev.ic;
    assert.ok(ic && ic.rho >= -1 && ic.rho <= 1 && ic.lo <= ic.rho && ic.rho <= ic.hi && ic.p >= 0 && ic.p <= 1);
    assert.ok(ic.nPerPhase >= 20 && ic.phases >= 200);
    assert.strictEqual(ev.supported, ic.lo > 0);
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
      td.tierStats.map(t => `${t.key} 중첩 ${t.avg1y.toFixed(1)} / 독립 ${t.nonOverlap1y.toFixed(1)}(n=${t.nonOverlapN})`).join(' · '));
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
    const vers = [...html.matchAll(/v18\.\d+/g), ...engSrc.matchAll(/v18\.\d+/g), ...uiSrc.matchAll(/v18\.\d+/g)].map(m => m[0]);
    assert.ok(vers.length >= 4 && vers.every(v => v === 'v18.3'), `inconsistent versions: ${vers}`);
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

  console.log(`\nALL ${passed} REPOSITORY TESTS PASSED (v18.3)!`);
})().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});

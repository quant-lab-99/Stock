/* ============================================================================
 * quant_engine.js — ETF 적립식 백테스트 엔진 v19.2
 *  - 데이터 수집/정규화(원주가 + 배당 분리), 백필 합성, 포트폴리오 시뮬레이터,
 *    성과/위험 분석, Fama-French 회귀, 몬테카를로, 퀀트 점수, AI 최적화기
 *  - 의존: quant_factor_db.js (QUANT_FACTOR_DB), offline_market_db.js (EMBEDDED_OFFLINE_MARKET_DB), fx_history_db.js (FX_HISTORY_DB)
 * ========================================================================== */
'use strict';

const GLOBAL_QUANT_CONFIG = Object.freeze({
  TAX_RATE: 0.22,                  // 해외주식 양도소득세 (지방세 포함)
  TAX_ALLOWANCE_KRW: 2500000,      // 연 기본공제
  US_DIV_WITHHOLDING: 0.15,        // 미국 배당 원천징수
  KR_DIV_TAX: 0.154,               // 국내 배당소득세
  KR_STOCK_SELL_TAX: 0.0020,       // 코스피 매도 거래세(농특세 포함, 2026년 기준 기본값; 일자별 krSellTaxRate 사용)
  KR_BROKER_FEE_CAP: 0.00015,      // 국내 온라인 매매수수료 상한(0.015%; 0% 선택 시 0%)
  EPS: 1e-9,
  TRADING_DAYS: 252,
  MC_ITERATIONS: 10000,
  AVAIL_TOLERANCE_DAYS: 10,        // 시작일 대비 데이터 시작 허용 오차(일)
  MODEL_SYNTH_RANK_MAX: 0.05,      // 모델 추정(팩터 회귀·레버리지 수식·듀레이션·유사 지수 대체) 백필 비중이 이 값 이상이면 실데이터 전략과 순위를 분리
  CORS_WORKER_PROXY: 'https://my-yahoo-proxy.wodyd9292.workers.dev/?url='
});

/* ----------------------------------------------------------------------------
 * 공용 유틸
 * -------------------------------------------------------------------------- */
class QuantUtils {
  static isDomestic(ticker) {
    if (!ticker) return false;
    if (ticker.endsWith('.KS') || ticker.endsWith('.KQ') || ticker === 'KOSPI' || ticker === '^KS11') return true;
    const cfg = TICKER_UNIVERSE[ticker];
    return cfg ? cfg.currency === 'KRW' : false;
  }

  static isKrStock(ticker) {
    const cfg = TICKER_UNIVERSE[ticker];
    return !!cfg && cfg.currency === 'KRW' && cfg.category === 'kr_top' && ticker !== 'KOSPI';
  }

  static formatKRW(val) {
    if (val === null || val === undefined || typeof val !== 'number' || !isFinite(val)) return '0원';
    const absVal = Math.abs(val);
    const sign = (val < 0 && Math.round(absVal) > 0) ? '-' : '';
    if (absVal >= 1e8) {
      const uk = Math.floor(absVal / 1e8);
      const man = Math.round((absVal % 1e8) / 1e4);
      if (man === 0) return `${sign}${uk.toLocaleString()}억 원`;
      if (man === 10000) return `${sign}${(uk + 1).toLocaleString()}억 원`;
      return `${sign}${uk.toLocaleString()}억 ${man.toLocaleString()}만 원`;
    } else if (absVal >= 1e4) {
      const man = Math.round(absVal / 1e4);
      if (man >= 10000) return `${sign}1억 원`;
      return `${sign}${man.toLocaleString()}만 원`;
    }
    const won = Math.round(absVal);
    if (won >= 10000) return `${sign}1만 원`;
    return `${sign}${won.toLocaleString()}원`;
  }

  static parseDateUTC(dateStr) {
    const p = dateStr.split('-');
    return Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2] || '1', 10));
  }

  static daysBetween(a, b) {
    return (QuantUtils.parseDateUTC(b) - QuantUtils.parseDateUTC(a)) / 86400000;
  }

  static escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * 시간 제한 JSON 수신 → { ok, status, data }. 응답 머리(timeout)와 본문(bodyTimeout)에 각각 제한을 둔다.
   * 머리만 받고 타이머를 풀면 본문 전송이 멈춘 연결에서 영원히 기다리게 되고, 같은 요청을 공유하는 백테스트·타이밍이 함께 멈춘다.
   */
  static async fetchJson(resource, { timeout = 8000, bodyTimeout = 15000 } = {}) {
    const controller = new AbortController();
    let timerId = null;
    const limit = (ms) => new Promise((_, reject) => {
      clearTimeout(timerId);
      timerId = setTimeout(() => { controller.abort(); reject(new Error(`timeout ${ms}ms`)); }, ms);
    });
    try {
      const r = await Promise.race([fetch(resource, { signal: controller.signal }), limit(timeout)]);
      if (!r.ok) return { ok: false, status: r.status, data: null };
      const data = await Promise.race([r.json(), limit(bodyTimeout)]);
      return { ok: true, status: r.status, data };
    } finally {
      clearTimeout(timerId);
    }
  }

  /** FNV-1a 32bit 해시 (시드 생성용) */
  static hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /** 시드 고정 난수 생성기 (재현 가능한 몬테카를로/부트스트랩) */
  static mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** CSV 셀: 따옴표 이스케이프 + 수식 주입(=,+,-,@) 방지 */
  static csvCell(v) {
    let s = (v === null || v === undefined) ? '' : String(v);
    if (/^[=+\-@\t\r\n]/.test(s) && (/^[\t\r\n]/.test(s) || isNaN(Number(s)))) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  static lowerBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (arr[m] < x) lo = m + 1; else hi = m;
    }
    return lo;
  }

  static lastIndexLE(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (arr[m] <= x) lo = m + 1; else hi = m;
    }
    return lo - 1;
  }

  static yieldToEventLoop() {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  static monthOf(dateStr) { return parseInt(dateStr.substring(5, 7), 10); }

  /** 코스피 매도 증권거래세(농특세 포함) 연도별 세율 */
  static krSellTaxRate(dateStr) {
    if (!dateStr) return GLOBAL_QUANT_CONFIG.KR_STOCK_SELL_TAX;
    if (dateStr < '2019-06-03') return 0.0030;
    if (dateStr < '2021-01-01') return 0.0025;
    if (dateStr < '2023-01-01') return 0.0023;
    if (dateStr < '2024-01-01') return 0.0020;
    if (dateStr < '2025-01-01') return 0.0018;
    if (dateStr < '2026-01-01') return 0.0015;
    return 0.0020;
  }

  /** 표준정규 누적분포함수 Φ(z) (Abramowitz & Stegun 근사) */
  static normalCDF(z) {
    if (!isFinite(z)) return z > 0 ? 1 : (z < 0 ? 0 : 0.5);
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return 0.5 * (1 + (z >= 0 ? erf : -erf));
  }

  /** 표준정규 역누적분포함수 Φ⁻¹(p) (Peter Acklam 근사) */
  static invNormalCDF(p) {
    if (!(p > 0)) return -8;
    if (!(p < 1)) return 8;
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    const plow = 0.02425, phigh = 1 - plow;
    if (p < plow) {
      const q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > phigh) {
      const q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  /** ln Γ(z) (Lanczos 근사, g=7) */
  static logGamma(z) {
    if (z < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * z))) - QuantUtils.logGamma(1 - z);
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
      -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    const x0 = z - 1;
    let x = c[0];
    for (let i = 1; i < 9; i++) x += c[i] / (x0 + i);
    const t = x0 + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (x0 + 0.5) * Math.log(t) - t + Math.log(x);
  }

  /** 정규화 불완전 베타함수 I_x(a, b) (연분수 전개) */
  static incompleteBeta(x, a, b) {
    if (!(x > 0)) return 0;
    if (x >= 1) return 1;
    const front = Math.exp(QuantUtils.logGamma(a + b) - QuantUtils.logGamma(a) - QuantUtils.logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    const cf = (xx, aa, bb) => {
      const TINY = 1e-300;
      const qab = aa + bb, qap = aa + 1, qam = aa - 1;
      let c = 1, d = 1 - qab * xx / qap;
      if (Math.abs(d) < TINY) d = TINY;
      d = 1 / d;
      let h = d;
      for (let m = 1; m <= 300; m++) {
        const m2 = 2 * m;
        let num = m * (bb - m) * xx / ((qam + m2) * (aa + m2));
        d = 1 + num * d; if (Math.abs(d) < TINY) d = TINY;
        c = 1 + num / c; if (Math.abs(c) < TINY) c = TINY;
        d = 1 / d; h *= d * c;
        num = -(aa + m) * (qab + m) * xx / ((aa + m2) * (qap + m2));
        d = 1 + num * d; if (Math.abs(d) < TINY) d = TINY;
        c = 1 + num / c; if (Math.abs(c) < TINY) c = TINY;
        d = 1 / d;
        const del = d * c;
        h *= del;
        if (Math.abs(del - 1) < 1e-13) break;
      }
      return h;
    };
    return x < (a + 1) / (a + b + 2) ? front * cf(x, a, b) / a : 1 - front * cf(1 - x, b, a) / b;
  }

  /** 스튜던트 t 누적분포함수 */
  static studentTCDF(t, df) {
    if (!isFinite(t)) return t > 0 ? 1 : 0;
    if (!(df > 0)) return QuantUtils.normalCDF(t);
    const tail = 0.5 * QuantUtils.incompleteBeta(df / (df + t * t), df / 2, 0.5);
    return t >= 0 ? 1 - tail : tail;
  }

  /** 스튜던트 t 분위수 (이분법) */
  static studentTQuantile(p, df) {
    if (!(p > 0)) return -Infinity;
    if (!(p < 1)) return Infinity;
    if (!(df > 0)) return QuantUtils.invNormalCDF(p);
    let lo = -1e4, hi = 1e4;
    for (let k = 0; k < 120; k++) {
      const mid = 0.5 * (lo + hi);
      if (QuantUtils.studentTCDF(mid, df) < p) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  /** 표본 평균·표준편차·95% 신뢰구간 (t 분포) */
  static meanCI(arr, level = 0.95) {
    const n = arr.length;
    if (n === 0) return { n: 0, mean: null, sd: null, se: null, lo: null, hi: null };
    const mean = arr.reduce((s, v) => s + v, 0) / n;
    if (n < 2) return { n, mean, sd: null, se: null, lo: null, hi: null };
    const sd = Math.sqrt(arr.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (n - 1));
    const se = sd / Math.sqrt(n);
    const tq = QuantUtils.studentTQuantile(1 - (1 - level) / 2, n - 1);
    return { n, mean, sd, se, lo: mean - tq * se, hi: mean + tq * se };
  }

  /** Welch 이표본 t 검정 (양측) — 평균 차이(a − b)와 95% 신뢰구간 */
  static welchTTest(a, b) {
    const A = QuantUtils.meanCI(a), B = QuantUtils.meanCI(b);
    if (A.n < 2 || B.n < 2) return null;
    const va = (A.sd * A.sd) / A.n, vb = (B.sd * B.sd) / B.n;
    const se = Math.sqrt(va + vb);
    const diff = A.mean - B.mean;
    if (!(se > 0)) return { diff, se: 0, df: A.n + B.n - 2, t: 0, p: 1, lo: diff, hi: diff };
    const df = (va + vb) * (va + vb) / ((va * va) / (A.n - 1) + (vb * vb) / (B.n - 1));
    const t = diff / se;
    const p = Math.min(1, 2 * (1 - QuantUtils.studentTCDF(Math.abs(t), df)));
    const tq = QuantUtils.studentTQuantile(0.975, df);
    return { diff, se, df, t, p, lo: diff - tq * se, hi: diff + tq * se };
  }

  /** 스피어만 순위상관 (동순위 평균 순위) */
  static spearman(x, y) {
    const n = Math.min(x.length, y.length);
    if (n < 3) return NaN;
    const rank = (v) => {
      const idx = Array.from({ length: n }, (_, i) => i).sort((p, q) => v[p] - v[q]);
      const r = new Float64Array(n);
      for (let i = 0; i < n;) {
        let j = i;
        while (j + 1 < n && v[idx[j + 1]] === v[idx[i]]) j++;
        const avgRank = (i + j) / 2 + 1;
        for (let k = i; k <= j; k++) r[idx[k]] = avgRank;
        i = j + 1;
      }
      return r;
    };
    const rx = rank(x), ry = rank(y);
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += rx[i]; my += ry[i]; }
    mx /= n; my /= n;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < n; i++) {
      const dx = rx[i] - mx, dy = ry[i] - my;
      sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
    }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
  }

  /**
   * 자기상관 보정(HAC) 장기분산 Σ_l k(l)·Σ_i u_i·u_{i−l} — u 는 평균 0 인 (가중) 잔차열
   *  kernel 'uniform' = Hansen–Hodrick(겹치는 h기간 수익: L = h−1), 'bartlett' = Newey–West
   */
  static hacVariance(u, L, kernel = 'uniform') {
    const n = u.length;
    let s = 0;
    for (let i = 0; i < n; i++) s += u[i] * u[i];
    for (let l = 1; l <= L && l < n; l++) {
      const k = kernel === 'bartlett' ? 1 - l / (L + 1) : 1;
      let c = 0;
      for (let i = l; i < n; i++) c += u[i] * u[i - l];
      s += 2 * k * c;
    }
    return s;
  }

  /** Holm 단계적 다중검정 보정 p 값 (입력 순서 유지) */
  static holmAdjust(ps) {
    const m = ps.length;
    const order = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
    const out = new Array(m);
    let run = 0;
    order.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (m - r) * p)); out[i] = run; });
    return out;
  }
}

/* ----------------------------------------------------------------------------
 * 자산 유니버스
 * -------------------------------------------------------------------------- */
const TICKER_UNIVERSE = {
  // ① 대표 지수 & 배당/섹터 ETF (USD)
  'SPY':   { name: 'SPDR S&P 500 ETF Trust', category: 'index_etf', currency: 'USD', base: '^GSPC', leverage: 1, fee: 0.000945, inceptDate: '1993-02', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'index_tracking' },
  'QQQ':   { name: 'Invesco QQQ Trust (나스닥 100)', category: 'index_etf', currency: 'USD', base: '^NDX', altBase: '^IXIC', leverage: 1, fee: 0.0020, inceptDate: '1999-04', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'index_tracking' },
  'VOO':   { name: 'Vanguard S&P 500 ETF (초저보수)', category: 'index_etf', currency: 'USD', base: 'SPY', leverage: 1, fee: 0.0003, inceptDate: '2010-10', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'index_tracking' },
  'VTI':   { name: 'Vanguard Total Stock Market (미국 전체)', category: 'index_etf', currency: 'USD', base: null, altBase: 'SPY', leverage: 1, fee: 0.0003, inceptDate: '2001-07', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'factor', factorModel: 'TOTAL_MARKET' },
  'QQQM':  { name: 'Invesco NASDAQ 100 ETF (초저보수)', category: 'index_etf', currency: 'USD', base: 'QQQ', leverage: 1, fee: 0.0015, inceptDate: '2020-11', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'index_tracking' },
  'IWM':   { name: 'iShares Russell 2000 ETF (중소형주)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0019, inceptDate: '2000-06', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'factor', factorModel: 'SMALL_CAP' },
  'SCHD':  { name: 'Schwab US Dividend Equity (미국 배당성장)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0006, inceptDate: '2011-11', allowBackfill: false, backfillMinDate: '2011-11', proxyType: 'direct' },
  'SPMO':  { name: 'Invesco S&P 500 Momentum ETF (모멘텀 팩터)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0013, inceptDate: '2015-11', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'factor', factorModel: 'LARGE_MOMENTUM' },
  'JEPI':  { name: 'JPMorgan Equity Premium Income (월배당 커버드콜)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0035, inceptDate: '2020-06', allowBackfill: false, backfillMinDate: '2020-06', proxyType: 'direct' },
  'SMH':   { name: 'VanEck Semiconductor ETF (반도체)', category: 'index_etf', currency: 'USD', base: '^SOX', leverage: 1, fee: 0.0035, inceptDate: '2000-07', allowBackfill: true, backfillMinDate: '1994-06', proxyType: 'index_tracking', proxyIndex: true, divGap: ['2000-06', '2011-12'] },
  'XLK':   { name: 'Technology Select Sector SPDR (기술주)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0008, inceptDate: '1999-01', allowBackfill: false, backfillMinDate: '1999-01', proxyType: 'direct' },
  'XLE':   { name: 'Energy Select Sector SPDR (에너지)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0008, inceptDate: '1999-01', allowBackfill: false, backfillMinDate: '1999-01', proxyType: 'direct' },
  'ARKK':  { name: 'ARK Innovation ETF (파괴적 혁신)', category: 'index_etf', currency: 'USD', base: null, leverage: 1, fee: 0.0075, inceptDate: '2014-11', allowBackfill: false, backfillMinDate: '2014-11', proxyType: 'direct' },

  // ② 레버리지 & 인버스 ETF
  'QLD':   { name: 'ProShares Ultra QQQ (나스닥 2배)', category: 'leveraged_etf', currency: 'USD', base: 'QQQ', leverage: 2, fee: 0.0095, inceptDate: '2006-07', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0065, trackingError: 0.0020 },
  'TQQQ':  { name: 'ProShares UltraPro QQQ (나스닥 3배)', category: 'leveraged_etf', currency: 'USD', base: 'QQQ', leverage: 3, fee: 0.0084, inceptDate: '2010-03', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0075, trackingError: 0.0035 },
  'SSO':   { name: 'ProShares Ultra S&P 500 (S&P 2배)', category: 'leveraged_etf', currency: 'USD', base: 'SPY', leverage: 2, fee: 0.0089, inceptDate: '2006-07', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0055, trackingError: 0.0018 },
  'UPRO':  { name: 'ProShares UltraPro S&P 500 (S&P 3배)', category: 'leveraged_etf', currency: 'USD', base: 'SPY', leverage: 3, fee: 0.0091, inceptDate: '2009-07', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0070, trackingError: 0.0030 },
  'SOXL':  { name: 'Direxion Semiconductor Bull 3X (반도체 3배)', category: 'leveraged_etf', currency: 'USD', base: '^SOX', leverage: 3, fee: 0.0075, inceptDate: '2010-04', allowBackfill: true, backfillMinDate: '1994-06', proxyType: 'leveraged', swapSpread: 0.0050, trackingError: 0.0045 },
  'GGLL':  { name: 'Direxion Daily GOOGL Bull 2X (구글 2배, 2024.04 이전 1.5배)', category: 'leveraged_etf', currency: 'USD', base: 'GOOGL', leverage: 2, fee: 0.0099, inceptDate: '2022-10', allowBackfill: true, backfillMinDate: '2004-09', proxyType: 'leveraged', swapSpread: 0.0470, trackingError: 0.0040 },
  'SQQQ':  { name: 'ProShares UltraPro Short QQQ (나스닥 -3배)', category: 'leveraged_etf', currency: 'USD', base: 'QQQ', leverage: -3, fee: 0.0095, inceptDate: '2010-03', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0015, trackingError: 0.0005 },
  'TMF':   { name: 'Direxion 20+ Year Treasury Bull 3X (미국채 3배)', category: 'leveraged_etf', currency: 'USD', base: 'TLT', leverage: 3, fee: 0.0091, inceptDate: '2009-05', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'leveraged', swapSpread: 0.0065, trackingError: 0.0025 },

  // ③ 안전자산 & 채권/원자재
  'TLT':   { name: 'iShares 20+ Year Treasury (미국 장기채)', category: 'bond_commodity', currency: 'USD', base: '^TYX', leverage: 1, fee: 0.0015, inceptDate: '2002-08', allowBackfill: true, backfillMinDate: '1985-01', proxyType: 'bond_duration' },
  'GLD':   { name: 'SPDR Gold Shares (금 현물)', category: 'bond_commodity', currency: 'USD', base: null, leverage: 1, fee: 0.0040, inceptDate: '2004-12', allowBackfill: false, backfillMinDate: '2004-12', proxyType: 'direct' },

  // ④ 미국 메가캡
  'AAPL':  { name: '애플 (Apple)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1985-01', allowBackfill: false, backfillMinDate: '1985-01', proxyType: 'direct' },
  'MSFT':  { name: '마이크로소프트 (Microsoft)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1986-04', allowBackfill: false, backfillMinDate: '1986-04', proxyType: 'direct' },
  'NVDA':  { name: '엔비디아 (NVIDIA)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1999-02', allowBackfill: false, backfillMinDate: '1999-02', proxyType: 'direct' },
  'GOOGL': { name: '구글 (Alphabet A)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '2004-09', allowBackfill: false, backfillMinDate: '2004-09', proxyType: 'direct' },
  'AMZN':  { name: '아마존 (Amazon)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1997-06', allowBackfill: false, backfillMinDate: '1997-06', proxyType: 'direct' },
  'META':  { name: '메타 (Meta Platforms)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '2012-06', allowBackfill: false, backfillMinDate: '2012-06', proxyType: 'direct' },
  'TSLA':  { name: '테슬라 (Tesla)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '2010-07', allowBackfill: false, backfillMinDate: '2010-07', proxyType: 'direct' },
  'BRK-B': { name: '버크셔해서웨이 (Berkshire B)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1996-06', allowBackfill: false, backfillMinDate: '1996-06', proxyType: 'direct' },
  'LLY':   { name: '일라이릴리 (Eli Lilly)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1985-01', allowBackfill: false, backfillMinDate: '1985-01', proxyType: 'direct' },
  'TSM':   { name: 'TSMC (대만반도체 ADR)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '1997-11', allowBackfill: false, backfillMinDate: '1997-11', proxyType: 'direct' },
  'AVGO':  { name: '브로드컴 (Broadcom)', category: 'us_top', currency: 'USD', base: null, leverage: 1, fee: 0, inceptDate: '2009-09', allowBackfill: false, backfillMinDate: '2009-09', proxyType: 'direct' },

  // ⑤ 한국 KOSPI & 대표주
  'KOSPI':             { name: '코스피 지수 (인덱스펀드 근사: 추정 배당 포함)', symbol: '^KS11', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0.0005, inceptDate: '1997-01', allowBackfill: false, backfillMinDate: '1997-01', proxyType: 'index_direct' },
  '삼성전자':          { name: '삼성전자 (005930)', symbol: '005930.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2000-01', allowBackfill: false, backfillMinDate: '2000-01', proxyType: 'direct' },
  'SK하이닉스':        { name: 'SK하이닉스 (000660)', symbol: '000660.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2003-01', allowBackfill: false, backfillMinDate: '2003-01', proxyType: 'direct' },
  'LG에너지솔루션':    { name: 'LG에너지솔루션 (373220)', symbol: '373220.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2022-02', allowBackfill: false, backfillMinDate: '2022-02', proxyType: 'direct' },
  '삼성바이오로직스':  { name: '삼성바이오로직스 (207940)', symbol: '207940.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2016-12', allowBackfill: false, backfillMinDate: '2016-12', proxyType: 'direct' },
  '현대차':            { name: '현대차 (005380)', symbol: '005380.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2000-01', allowBackfill: false, backfillMinDate: '2000-01', proxyType: 'direct' },
  '기아':              { name: '기아 (000270)', symbol: '000270.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2000-01', allowBackfill: false, backfillMinDate: '2000-01', proxyType: 'direct' },
  '셀트리온':          { name: '셀트리온 (068270)', symbol: '068270.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2005-08', allowBackfill: false, backfillMinDate: '2005-08', proxyType: 'direct' },
  'KB금융':            { name: 'KB금융 (105560)', symbol: '105560.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2008-11', allowBackfill: false, backfillMinDate: '2008-11', proxyType: 'direct' },
  'NAVER':             { name: 'NAVER (035420)', symbol: '035420.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2002-11', allowBackfill: false, backfillMinDate: '2002-11', proxyType: 'direct' },
  '카카오':            { name: '카카오 (035720)', symbol: '035720.KS', category: 'kr_top', currency: 'KRW', base: null, leverage: 1, fee: 0, inceptDate: '2014-10', allowBackfill: false, backfillMinDate: '2014-10', proxyType: 'direct' }
};

// S&P 500 연 배당률 — 1988년 이후는 총수익지수(^SP500TR)와 가격지수(^GSPC)의 연간 차이에서 엔진의 분기 지급 방식으로 역산,
// 1985~1987년은 공표된 연간 총수익·가격 수익률에서 역산
const SP500_DIV_YIELD_BY_YEAR = {
  1985: 0.0421, 1986: 0.0349, 1987: 0.0312, 1988: 0.0369, 1989: 0.0344, 1990: 0.0365, 1991: 0.0325, 1992: 0.0299,
  1993: 0.0279, 1994: 0.0287, 1995: 0.0256, 1996: 0.0222, 1997: 0.0179, 1998: 0.0150, 1999: 0.0126, 2000: 0.0115,
  2001: 0.0132, 2002: 0.0164, 2003: 0.0181, 2004: 0.0172, 2005: 0.0184, 2006: 0.0190, 2007: 0.0188, 2008: 0.0240,
  2009: 0.0242, 2010: 0.0201, 2011: 0.0210, 2012: 0.0227, 2013: 0.0213, 2014: 0.0205, 2015: 0.0211, 2016: 0.0220,
  2017: 0.0200, 2018: 0.0196, 2019: 0.0201, 2020: 0.0183, 2021: 0.0142, 2022: 0.0164, 2023: 0.0165, 2024: 0.0138,
  2025: 0.0128, 2026: 0.0120
};
const NDX_DIV_YIELD_BY_YEAR = {
  1985: 0.005, 1986: 0.005, 1987: 0.005, 1988: 0.005, 1989: 0.005, 1990: 0.005, 1991: 0.004, 1992: 0.004,
  1993: 0.003, 1994: 0.003, 1995: 0.003, 1996: 0.002, 1997: 0.002, 1998: 0.002, 1999: 0.001, 2000: 0.001,
  2001: 0.001, 2002: 0.002, 2003: 0.004, 2004: 0.004, 2005: 0.004, 2006: 0.004, 2007: 0.005, 2008: 0.008,
  2009: 0.008, 2010: 0.008, 2011: 0.009, 2012: 0.011, 2013: 0.012, 2014: 0.011, 2015: 0.011, 2016: 0.012,
  2017: 0.010, 2018: 0.010, 2019: 0.009, 2020: 0.007, 2021: 0.005, 2022: 0.008, 2023: 0.007, 2024: 0.006,
  2025: 0.006, 2026: 0.006
};
// 반도체 지수(^SOX) 연 배당률 추정 — 2002년 이후는 SOXX 분배금 + 보수, 2001년 이전은 주요 구성종목(인텔·TI·AMAT·마이크론·ADI·KLA·모토로라)의
// 실제 배당률 평균. 1990년대~2000년대 초 반도체 기업은 배당이 거의 없어, 전 기간 1.2% 가정은 상장 전 수익률을 부풀렸다
const SOX_DIV_YIELD_BY_YEAR = {
  1994: 0.003, 1995: 0.003, 1996: 0.003, 1997: 0.002, 1998: 0.002, 1999: 0.001, 2000: 0.001, 2001: 0.002, 2002: 0.003,
  2003: 0.003, 2004: 0.004, 2005: 0.005, 2006: 0.007, 2007: 0.010, 2008: 0.014, 2009: 0.014, 2010: 0.010, 2011: 0.012,
  2012: 0.017, 2013: 0.018, 2014: 0.019, 2015: 0.018, 2016: 0.018, 2017: 0.0155, 2018: 0.018, 2019: 0.0195, 2020: 0.015,
  2021: 0.0125, 2022: 0.015, 2023: 0.013, 2024: 0.010, 2025: 0.010, 2026: 0.007
};
/** 연도별 표 조회 — 표에 없는 해는 가장 가까운 해의 값을 쓴다 (새해가 되면 배당률·금리가 옛 기본값으로 튀던 문제 방지) */
const yearTableValue = (table, year) => {
  if (table[year] !== undefined) return table[year];
  const ys = Object.keys(table).map(Number);
  return table[Math.min(Math.max(year, Math.min(...ys)), Math.max(...ys))];
};
const INDEX_DIVIDEND_YIELD = {
  '^GSPC': (y) => yearTableValue(SP500_DIV_YIELD_BY_YEAR, y),
  '^NDX':  (y) => yearTableValue(NDX_DIV_YIELD_BY_YEAR, y),
  '^IXIC': () => 0.009,
  '^RUT':  () => 0.014,
  '^SOX':  (y) => yearTableValue(SOX_DIV_YIELD_BY_YEAR, y),
  '^KS11': () => 0.017
};

// fx_history_db.js(연준 H.10 일별 환율)를 불러오지 못했을 때만 쓰는 월평균 근사치
const FX_PRE2004_ANCHORS = [
  ['1985-01-15', 830], ['1985-06-15', 880], ['1985-12-15', 890], ['1986-06-15', 885], ['1986-12-15', 862],
  ['1987-06-15', 805], ['1987-12-15', 795], ['1988-06-15', 730], ['1988-12-15', 685], ['1989-06-15', 668],
  ['1989-12-15', 679], ['1990-06-15', 715], ['1990-12-15', 716], ['1991-06-15', 726], ['1991-12-15', 760],
  ['1992-06-15', 786], ['1992-12-15', 788], ['1993-06-15', 806], ['1993-12-15', 809], ['1994-06-15', 806],
  ['1994-12-15', 789], ['1995-06-15', 759], ['1995-12-15', 773], ['1996-06-15', 805], ['1996-12-15', 839],
  ['1997-01-15', 850], ['1997-02-15', 866], ['1997-03-15', 880], ['1997-04-15', 894], ['1997-05-15', 892],
  ['1997-06-15', 889], ['1997-07-15', 891], ['1997-08-15', 895], ['1997-09-15', 909], ['1997-10-15', 922],
  ['1997-11-15', 1025], ['1997-12-15', 1484], ['1998-01-15', 1706], ['1998-02-15', 1623], ['1998-03-15', 1506],
  ['1998-04-15', 1392], ['1998-05-15', 1394], ['1998-06-15', 1397], ['1998-07-15', 1301], ['1998-08-15', 1302],
  ['1998-09-15', 1374], ['1998-10-15', 1328], ['1998-11-15', 1255], ['1998-12-15', 1206], ['1999-01-15', 1175],
  ['1999-03-15', 1227], ['1999-06-15', 1161], ['1999-09-15', 1198], ['1999-12-15', 1139], ['2000-03-15', 1117],
  ['2000-06-15', 1118], ['2000-09-15', 1115], ['2000-10-15', 1139], ['2000-11-15', 1175], ['2000-12-15', 1265],
  ['2001-03-15', 1304], ['2001-04-15', 1320], ['2001-06-15', 1297], ['2001-09-15', 1296], ['2001-12-15', 1291],
  ['2002-03-15', 1322], ['2002-06-15', 1250], ['2002-09-15', 1215], ['2002-12-15', 1203], ['2003-03-15', 1253],
  ['2003-06-15', 1195], ['2003-09-15', 1170], ['2003-11-28', 1195]
];

const FALLBACK_TBILL_PCT = {
  1985: 7.5, 1986: 6.0, 1987: 5.8, 1988: 6.7, 1989: 8.1, 1990: 7.5, 1991: 5.4, 1992: 3.4, 1993: 3.0, 1994: 4.3,
  1995: 5.5, 1996: 5.0, 1997: 5.1, 1998: 4.8, 1999: 4.7, 2000: 5.8, 2001: 3.4, 2002: 1.6, 2003: 1.0, 2004: 1.4,
  2005: 3.2, 2006: 4.7, 2007: 4.4, 2008: 1.4, 2009: 0.15, 2010: 0.14, 2011: 0.05, 2012: 0.09, 2013: 0.06, 2014: 0.03,
  2015: 0.05, 2016: 0.32, 2017: 0.93, 2018: 1.94, 2019: 2.06, 2020: 0.37, 2021: 0.05, 2022: 2.02, 2023: 5.07, 2024: 4.97,
  2025: 4.2, 2026: 3.9
};

// 1991년 이후: OECD 집계 한국 91일물 CD금리(FRED IR3TIB01KRM156N) 연평균, 2026년은 1~11월 평균. 1990년 이전은 추정치
const KRW_RF_PCT_BY_YEAR = {
  1985: 10.0, 1986: 10.0, 1987: 10.0, 1988: 10.0, 1989: 11.0, 1990: 14.5, 1991: 18.3, 1992: 16.4, 1993: 13.0, 1994: 13.3,
  1995: 14.0, 1996: 12.6, 1997: 13.4, 1998: 15.2, 1999: 6.8,  2000: 7.1,  2001: 5.3,  2002: 4.8,  2003: 4.3,  2004: 3.8,
  2005: 3.6,  2006: 4.5,  2007: 5.2,  2008: 5.5,  2009: 2.6,  2010: 2.7,  2011: 3.4,  2012: 3.3,  2013: 2.7,  2014: 2.5,
  2015: 1.8,  2016: 1.5,  2017: 1.4,  2018: 1.7,  2019: 1.7,  2020: 0.9,  2021: 0.9,  2022: 2.5,  2023: 3.7,  2024: 3.6,
  2025: 2.7,  2026: 3.0
};

const FACTOR_MODELS = {
  LARGE_MOMENTUM: {
    label: 'Fama-French 대형 모멘텀(BIG HiPRIOR)·시장(MKT) 가중합 100% + 규모(SMB) 보정',
    names: ['BIG_HiPRIOR−RF', 'MKT−RF', 'SMB'],
    x: [
      (r) => (r.bigHi === null || r.rf === null) ? NaN : r.bigHi - r.rf,
      (r) => r.mktRf === null ? NaN : r.mktRf,
      (r) => r.smb === null ? NaN : r.smb
    ],
    sumFirstTwo: true,
    resVolMode: 'mom_disp',
    defaults: [0.68, 0.32, -0.18]
  },
  SMALL_CAP: {
    // 상장 전(1987-09~2000-05) 실제 러셀 2000 지수와 대조해 고른 식: 모멘텀별 소형주 3개를 똑같이 섞던 이전 식보다
    // 월 상관 0.974→0.991, 월 추적오차 연 4.5%→2.8%, 변동성 과소(17.8%)→실제(19.4%)에 근접(20.1%)
    label: 'Fama-French 3팩터(시장·규모·가치) 회귀',
    names: ['MKT−RF', 'SMB', 'HML'],
    x: [(r) => r.mktRf === null ? NaN : r.mktRf, (r) => r.smb === null ? NaN : r.smb, (r) => r.hml === null ? NaN : r.hml],
    defaults: [1.05, 0.87, 0.05]
  },
  TOTAL_MARKET: {
    label: 'CRSP 미국 전체시장 가치가중 총수익(MKT-RF + RF) 기반',
    names: ['MKT−RF'],
    x: [(r) => r.mktRf === null ? NaN : r.mktRf],
    defaults: [1.0],
    residualMode: 'none',
    // VTI 가 추종하는 미국 전체시장 자체의 실제 수익률이라 지수 추종 백필로 분류 (상장 전 VTSMX 대조: 월 상관 0.999, 월 추적오차 연 0.6%)
    indexReplica: true
  }
};

/* ----------------------------------------------------------------------------
 * Fama-French 데이터 및 금리
 * -------------------------------------------------------------------------- */
class FactorData {
  static _idx = null;
  static _rfFilled = null;
  static _mktVol = null;
  static _momDispVol = null;

  static available() {
    return typeof QUANT_FACTOR_DB !== 'undefined' && Array.isArray(QUANT_FACTOR_DB.dates) && QUANT_FACTOR_DB.dates.length > 0;
  }

  static _init() {
    if (this._idx) return;
    this._idx = new Map();
    if (!this.available()) return;
    const D = QUANT_FACTOR_DB;
    const len = D.dates.length;
    D.dates.forEach((d, i) => this._idx.set(d, i));
    const rf = new Float64Array(len);
    let last = NaN;
    for (let i = 0; i < len; i++) {
      if (D.rf[i] !== null && D.rf[i] !== undefined) last = D.rf[i];
      rf[i] = last;
    }
    const firstValid = rf.findIndex(v => !isNaN(v));
    if (firstValid > 0) for (let i = 0; i < firstValid; i++) rf[i] = rf[firstValid];
    this._rfFilled = rf;

    // 21거래일 롤링 RMS 시장변동성 및 대형 모멘텀 스타일 분산 변동성(BIG_Hi − MKT)
    const calcRollingRms = (valAt) => {
      const out = new Float64Array(len);
      const W = 21;
      let sqSum = 0, cnt = 0;
      const valid = new Uint8Array(len);
      const vals = new Float64Array(len);
      for (let i = 0; i < len; i++) {
        const v = valAt(i);
        if (v !== null && v !== undefined && isFinite(v)) {
          valid[i] = 1; vals[i] = v; sqSum += v * v; cnt++;
        }
        if (i >= W && valid[i - W]) {
          sqSum -= vals[i - W] * vals[i - W]; cnt--;
        }
        out[i] = cnt > 0 ? Math.sqrt(Math.max(1e-10, sqSum / cnt)) : NaN;
      }
      return out;
    };
    this._mktVol = calcRollingRms(i => D.mktrf[i]);
    this._momDispVol = calcRollingRms(i => {
      const bh = D.bigHi[i], rfV = D.rf[i], mkt = D.mktrf[i];
      if ([bh, rfV, mkt].some(x => x === null || x === undefined || !isFinite(x))) return NaN;
      return (bh - rfV) - mkt;
    });
  }

  static meta() { return this.available() ? QUANT_FACTOR_DB.meta : null; }

  static dateRange() {
    if (!this.available()) return null;
    const ds = QUANT_FACTOR_DB.dates;
    return [ds[0], ds[ds.length - 1]];
  }

  static allDates() {
    return this.available() ? QUANT_FACTOR_DB.dates : [];
  }

  static mktVolAt(dateStr) {
    this._init();
    const i = this._idx.get(dateStr);
    return (i !== undefined && this._mktVol && isFinite(this._mktVol[i])) ? this._mktVol[i] : null;
  }

  static momDispVolAt(dateStr) {
    this._init();
    const i = this._idx.get(dateStr);
    return (i !== undefined && this._momDispVol && isFinite(this._momDispVol[i])) ? this._momDispVol[i] : null;
  }

  static hasFF6(dateStr) {
    const r = this.row(dateStr);
    if (!r) return false;
    return [r.mktRf, r.smb, r.hml, r.rmw, r.cma, r.mom, r.rf].every(x => x !== null && x !== undefined && isFinite(x));
  }

  static row(dateStr) {
    this._init();
    const i = this._idx.get(dateStr);
    if (i === undefined) return null;
    const D = QUANT_FACTOR_DB;
    return {
      mktRf: D.mktrf[i], smb: D.smb[i], hml: D.hml[i], rmw: D.rmw[i], cma: D.cma[i], rf: D.rf[i], mom: D.mom[i],
      bigHi: D.bigHi[i]
    };
  }

  static rfDaily(dateStr) {
    this._init();
    if (!this._rfFilled) return null;
    const k = QuantUtils.lastIndexLE(QUANT_FACTOR_DB.dates, dateStr);
    if (k < 0) return null;
    return this._rfFilled[k];
  }
}

class HistoricalInterestRates {
  static rfDaily(dateStr) {
    const v = FactorData.rfDaily(dateStr);
    if (v !== null && !isNaN(v)) return v;
    const year = parseInt(dateStr.substring(0, 4), 10);
    const pct = yearTableValue(FALLBACK_TBILL_PCT, year);
    return pct / 100 / GLOBAL_QUANT_CONFIG.TRADING_DAYS;
  }

  static krwRfDaily(dateStr) {
    const year = parseInt(dateStr.substring(0, 4), 10);
    const pct = yearTableValue(KRW_RF_PCT_BY_YEAR, year);
    return pct / 100 / GLOBAL_QUANT_CONFIG.TRADING_DAYS;
  }
}

/**
 * 원/달러 환율 이력
 *  2014년까지: 미국 연준 H.10 일별 고시환율(fx_history_db.js) / 2015년부터: Yahoo KRW=X
 *  Yahoo KRW=X 는 2003-12 이후만 있고, 2003~2014년에는 하루짜리 가짜 급등락(연준 고시 대비 최대 5%)이 많아
 *  원화 환산 변동성·샤프·MDD 를 왜곡한다. 2015년부터는 두 자료가 거의 같다.
 */
class FxHistory {
  static _map = null;
  static _dates = null;
  /** 원화 자유변동환율제 시행일 (이전은 하루 변동폭이 제한된 관리환율) */
  static FREE_FLOAT_FROM = '1997-12-16';

  static _db() {
    return (typeof FX_HISTORY_DB !== 'undefined' && FX_HISTORY_DB && FX_HISTORY_DB.months && FX_HISTORY_DB.meta?.end) ? FX_HISTORY_DB : null;
  }

  static available() { return !!this._db(); }

  /** 연준 고시환율을 쓰는 마지막 날짜 (파일이 없으면 '') */
  static lastDate() { return this._db()?.meta.end || ''; }

  /** 날짜순 Map(YYYY-MM-DD → 원/달러) */
  static series() {
    if (this._map) return this._map;
    const m = new Map();
    const db = this._db();
    if (db) {
      Object.keys(db.months).sort().forEach(ym => db.months[ym].split(' ').forEach(x => {
        const [day, v] = x.split(':');
        const n = Number(v);
        if (n > 0) m.set(`${ym}-${day}`, n);
      }));
      this._map = m;
    }
    return m;
  }

  /** KRW=X 시세의 연준 고시 구간을 통째로 바꿔 끼운다. 다시 적용해도 결과가 같다. */
  static overlay(res) {
    const h = this.series();
    if (!res || !res.priceMap || h.size === 0) return res;
    const end = this.lastDate();
    const later = Array.from(res.priceMap.entries()).filter(([d]) => d > end).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    res.priceMap = new Map([...h, ...later]);
    return res;
  }

  /** 환율 시세가 없는 날의 대체값: 연준 고시환율(해당일 이전 최근값) → 월평균 근사 */
  static fallback(dateStr) {
    const h = this.series();
    if (h.size > 0) {
      if (!this._dates) this._dates = Array.from(h.keys());
      const k = QuantUtils.lastIndexLE(this._dates, dateStr);
      if (k >= 0) return h.get(this._dates[k]);
    }
    return this.pre2004(dateStr < '2004-01-01' ? dateStr : '2003-11-28');
  }

  static pre2004(dateStr) {
    const A = FX_PRE2004_ANCHORS;
    if (dateStr <= A[0][0]) return A[0][1];
    const t = QuantUtils.parseDateUTC(dateStr);
    for (let k = 1; k < A.length; k++) {
      if (dateStr <= A[k][0]) {
        const t0 = QuantUtils.parseDateUTC(A[k - 1][0]);
        const t1 = QuantUtils.parseDateUTC(A[k][0]);
        const w = (t - t0) / (t1 - t0);
        return A[k - 1][1] + (A[k][1] - A[k - 1][1]) * w;
      }
    }
    return A[A.length - 1][1];
  }
}

/* ----------------------------------------------------------------------------
 * 캐시 (IndexedDB, 24h TTL)
 * -------------------------------------------------------------------------- */
class QuantDataCache {
  static dbName = 'QuantBacktestCacheDB_v16';
  static storeName = 'timeSeriesStore';
  static TTL_MS = 24 * 60 * 60 * 1000;
  static dbPromise = null;

  static async openDB() {
    if (typeof indexedDB === 'undefined') return null;
    if (this.dbPromise) return this.dbPromise;
    let syncFailed = false;
    let p;
    p = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(this.storeName)) db.createObjectStore(this.storeName);
        };
        req.onsuccess = (e) => { const db = e.target.result; this._pruneExpired(db); resolve(db); };
        req.onerror = (e) => { if (this.dbPromise === p) this.dbPromise = null; reject(e.target.error); };
      } catch (err) {
        syncFailed = true;
        reject(err);
      }
    });
    if (!syncFailed) this.dbPromise = p;
    return p;
  }

  /** 만료된 항목 삭제 — 키에 마감일이 들어 있어 지난 날짜의 항목은 다시 읽히지 않고 쌓이기만 한다 (페이지당 한 번) */
  static _pruneExpired(db) {
    try {
      const req = db.transaction(this.storeName, 'readwrite').objectStore(this.storeName).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        const ts = c.value && c.value.timestamp;
        if (!ts || Date.now() - ts >= this.TTL_MS) c.delete();
        c.continue();
      };
    } catch { /* 정리 실패는 무시 (읽기 때 TTL 로 다시 걸러짐) */ }
  }

  static async get(key) {
    try {
      const db = await this.openDB();
      if (!db) return null;
      return await new Promise((resolve) => {
        const req = db.transaction(this.storeName, 'readonly').objectStore(this.storeName).get(key);
        req.onsuccess = () => {
          const res = req.result;
          resolve(res && res.timestamp && (Date.now() - res.timestamp < this.TTL_MS) ? res : null);
        };
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  }

  static async set(key, value) {
    try {
      const db = await this.openDB();
      if (!db) return;
      value.timestamp = Date.now();
      db.transaction(this.storeName, 'readwrite').objectStore(this.storeName).put(value, key);
    } catch (e) { console.warn('[Cache] write error:', e); }
  }
}

/* ----------------------------------------------------------------------------
 * 가격 정규화
 * -------------------------------------------------------------------------- */
class PriceSeriesNormalizer {
  static sortedEntries(map) {
    return Array.from(map.entries())
      .filter(([d, p]) => typeof d === 'string' && typeof p === 'number' && isFinite(p) && p > 0)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  static sanitize(entries) {
    const out = [];
    for (let i = 0; i < entries.length; i++) {
      const p = entries[i][1];
      if (i > 0 && i < entries.length - 1) {
        const prev = entries[i - 1][1], next = entries[i + 1][1];
        const jump = p / prev, back = next / prev;
        if ((jump > 4 || jump < 0.25) && back > 0.8 && back < 1.25) continue;
      }
      out.push(entries[i]);
    }
    return out;
  }

  static alignDivs(dates, divMap) {
    const out = new Map();
    if (!divMap) return out;
    for (const [d, a] of divMap.entries()) {
      if (!(typeof a === 'number' && a > 0)) continue;
      const k = QuantUtils.lowerBound(dates, d);
      if (k <= 0 || k >= dates.length) continue;
      if (QuantUtils.daysBetween(d, dates[k]) > 10) continue;
      out.set(k, (out.get(k) || 0) + a);
    }
    return out;
  }

  static fromAdjusted(adjMap, divMap) {
    const e = this.sanitize(this.sortedEntries(adjMap));
    const dates = e.map(x => x[0]);
    const divAt = this.alignDivs(dates, divMap);
    const raw = new Array(e.length);
    const cleanDivs = new Map();
    let f = 1.0;
    for (let i = e.length - 1; i >= 0; i--) {
      raw[i] = e[i][1] / f;
      const D = divAt.get(i);
      if (D && i > 0) {
        const prevRaw = e[i - 1][1] / f + D;
        const y = D / prevRaw;
        if (y > 0 && y < 0.35) {
          f *= (1 - y);
          cleanDivs.set(dates[i], D);
        }
      }
    }
    return { priceMap: new Map(dates.map((d, i) => [d, raw[i]])), divMap: cleanDivs };
  }

  static fromRaw(rawMap, divMap) {
    const e = this.sanitize(this.sortedEntries(rawMap));
    const dates = e.map(x => x[0]);
    const divAt = this.alignDivs(dates, divMap);
    const cleanDivs = new Map();
    for (const [k, D] of divAt.entries()) {
      const y = D / e[k - 1][1];
      if (y > 0 && y < 0.35) cleanDivs.set(dates[k], D);
    }
    return { priceMap: new Map(e), divMap: cleanDivs };
  }

  /**
   * 원본(Yahoo) 시세가 제대로 반영하지 못한 기업행위 보정 — 심볼 → 설정
   *  listedFrom: 이 날짜 이전 시세는 상장 전 정체·더미 가격이므로 버린다.
   *  spinoffs  : 인적분할 재상장 구간. 원본은 분할 신설회사 주식 가치를 빠뜨리거나(삼성바이오로직스)
   *              주식 수 감소를 이틀만 반영해 가짜 급등락이 생긴다(NAVER). 재상장일 수익이 실제 주주 수익
   *              (존속 비율 × 존속 종가 + 신설 비율 × 신설 종가) ÷ 정지 직전 종가 − 1 이 되도록 재상장일 이전 시세·배당
   *              전체를 같은 비율로 소급 조정하고(신설회사 주식을 재상장일 종가에 팔아 재투자한 것과 같음),
   *              거래정지 구간은 정지 직전 종가로 채운다. 이미 보정된 시세에는 비율이 1이 되어 다시 적용해도 그대로다.
   */
  static KNOWN_CORPORATE_ACTIONS = {
    '105560.KS': { listedFrom: '2008-10-10', label: 'KB금융지주 상장(2008-10-10) 이전 원본 시세는 상장 전 정체 가격이라 제외' },
    '035420.KS': {
      spinoffs: [{
        haltFrom: '2013-07-30', relist: '2013-08-29', keep: 0.6849, spin: 0.3151,
        preClose: 359750, relistClose: 480000, spinClose: 127500,
        label: 'NHN 인적분할(NAVER 0.6849 : NHN엔터테인먼트 0.3151, 2013-08-29 재상장 종가 NAVER 480,000원·NHN엔터 127,500원)'
      }]
    },
    '207940.KS': {
      spinoffs: [{
        haltFrom: '2025-10-30', relist: '2025-11-24', keep: 0.6503913, spin: 0.3496087,
        preClose: 1221000, relistClose: 1789000, spinClose: 438500,
        label: '삼성에피스홀딩스 인적분할(삼성바이오로직스 0.6503913 : 삼성에피스홀딩스 0.3496087, 2025-11-24 재상장 종가 삼성에피스홀딩스 438,500원)'
      }]
    }
  };

  static spinoffHolderReturn(so) {
    return (so.keep * so.relistClose + so.spin * so.spinClose) / so.preClose - 1;
  }

  /** res({priceMap, divMap}) 를 제자리에서 보정해 돌려준다. 보정 내역은 res.corporateActions 에 남긴다. */
  static applyCorporateActions(sym, res) {
    if (sym === 'KRW=X') return FxHistory.overlay(res);
    const ca = sym ? this.KNOWN_CORPORATE_ACTIONS[sym] : null;
    if (!ca || !res || !res.priceMap || res.priceMap.size === 0) return res;
    let entries = this.sortedEntries(res.priceMap);
    const divs = new Map(res.divMap || []);
    const applied = [];
    if (ca.listedFrom) {
      entries = entries.filter(([d]) => d >= ca.listedFrom);
      for (const d of Array.from(divs.keys())) if (d < ca.listedFrom) divs.delete(d);
      applied.push({ type: 'listing', date: ca.listedFrom, label: ca.label });
    }
    for (const so of ca.spinoffs || []) {
      const iRel = entries.findIndex(([d]) => d >= so.relist);
      if (iRel <= 0 || entries[iRel][0] !== so.relist) continue;
      let iPre = -1;
      for (let i = iRel - 1; i >= 0; i--) if (entries[i][0] < so.haltFrom) { iPre = i; break; }
      if (iPre < 0) continue;
      const pPre = entries[iPre][1];
      for (let i = iPre + 1; i < iRel; i++) entries[i] = [entries[i][0], pPre];
      const R = this.spinoffHolderReturn(so);
      const F = entries[iRel][1] / (pPre * (1 + R));
      if (!(F > 0) || !isFinite(F)) continue;
      if (Math.abs(F - 1) > 1e-6) {
        for (let i = 0; i < iRel; i++) entries[i] = [entries[i][0], entries[i][1] * F];
        for (const [d, v] of Array.from(divs.entries())) if (d < so.relist) divs.set(d, v * F);
      }
      applied.push({ type: 'spinoff', date: so.relist, haltFrom: so.haltFrom, holderReturn: R, factor: F, label: so.label });
    }
    res.priceMap = new Map(entries);
    res.divMap = divs;
    if (applied.length) res.corporateActions = applied;
    return res;
  }

  /** 공식 자료로 확인된 실제 특별배당 (이상치 안내에서 제외) — 심볼 → { 배당락일: 설명 } */
  static KNOWN_SPECIAL_DIVIDENDS = {
    MSFT: { '2004-11-15': '2004년 주당 3달러 특별배당(+정기 0.08달러, Microsoft 투자자 자료)' }
  };

  /**
   * 직전 종가 대비 단일 배당률이 thr 이상인 배당 목록 (원본 데이터 오류 의심 안내용, 계산에서 제외하지는 않음)
   * 예: 000660.KS 2003-12-29 675원 / 직전 종가 5,040원 = 13.4%
   * sym 을 주면 KNOWN_SPECIAL_DIVIDENDS 에 등록된 확인된 특별배당은 뺀다.
   */
  static suspiciousDividends(series, from, to, thr = 0.10, sym = null) {
    if (!series || !series.divMap || !series.priceMap || series.divMap.size === 0) return [];
    const known = (sym && this.KNOWN_SPECIAL_DIVIDENDS[sym]) || null;
    const dates = Array.from(series.priceMap.keys()).sort();
    const out = [];
    series.divMap.forEach((D, d) => {
      if (!(D > 0) || (from && d < from) || (to && d > to) || (known && known[d])) return;
      const k = QuantUtils.lowerBound(dates, d);
      if (k <= 0) return;
      const prev = series.priceMap.get(dates[k - 1]);
      if (prev > 0 && D / prev >= thr) out.push({ date: d, amount: D, prevClose: prev, yieldPct: (D / prev) * 100 });
    });
    return out.sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  static filterYears(res, startYear, endYear) {
    const startBound = `${startYear}-01-01`;
    const inRange = (d) => {
      const y = parseInt(d.substring(0, 4), 10);
      return y >= startYear && y <= endYear;
    };
    const inEntries = [];
    let anchorDate = null, anchorVal = 0;
    for (const [d, v] of res.priceMap.entries()) {
      if (d < startBound) {
        if (!anchorDate || d > anchorDate) { anchorDate = d; anchorVal = v; }
      } else if (inRange(d)) {
        inEntries.push([d, v]);
      }
    }
    const pm = new Map();
    if (inEntries.length > 0 && anchorDate && QuantUtils.daysBetween(anchorDate, startBound) <= 14) {
      pm.set(anchorDate, anchorVal);
    }
    for (let i = 0; i < inEntries.length; i++) pm.set(inEntries[i][0], inEntries[i][1]);
    return {
      priceMap: pm,
      divMap: new Map(Array.from(res.divMap.entries()).filter(([d]) => inRange(d))),
      source: res.source,
      divsMissing: !!res.divsMissing,
      asOf: res.asOf || null,
      tailAdded: res.tailAdded || 0,
      tailFailed: !!res.tailFailed,
      refreshFailed: !!res.refreshFailed
    };
  }
}

/* ----------------------------------------------------------------------------
 * 시세 수집
 * -------------------------------------------------------------------------- */
class MarketDataFetcher {
  static _offline = new Map();
  static _polyTimes = [];
  static POLYGON_INDEX = { '^GSPC': 'I:SPX', '^NDX': 'I:NDX', '^IXIC': 'I:COMP', '^RUT': 'I:RUT', '^SOX': 'I:SOX', '^VIX': 'I:VIX', '^VXN': 'I:VXN' };

  static resolveSymbol(ticker) {
    if (!ticker) return ticker;
    if (ticker === 'KOSPI') return '^KS11';
    return TICKER_UNIVERSE[ticker]?.symbol || ticker;
  }

  static _offlineDB() {
    return (typeof EMBEDDED_OFFLINE_MARKET_DB !== 'undefined' && EMBEDDED_OFFLINE_MARKET_DB && EMBEDDED_OFFLINE_MARKET_DB.prices)
      ? EMBEDDED_OFFLINE_MARKET_DB : null;
  }

  static maxAvailableYearMonth() {
    const now = new Date();
    const nowYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const dbYM = (this._offlineDB()?.meta?.lastDate || '').slice(0, 7);
    return (/^\d{4}-\d{2}$/.test(dbYM) && dbYM > nowYM) ? dbYM : nowYM;
  }

  static maxAvailableYear() {
    return parseInt(this.maxAvailableYearMonth().slice(0, 4), 10);
  }

  static getOfflineFull(ticker) {
    const sym = this.resolveSymbol(ticker);
    if (this._offline.has(sym)) return this._offline.get(sym);
    const DB = this._offlineDB();
    if (!DB) return null;
    const p = DB.prices[sym] || DB.prices[ticker];
    if (!p || Object.keys(p).length === 0) { this._offline.set(sym, null); return null; }
    const d = (DB.divs && (DB.divs[sym] || DB.divs[ticker])) || {};
    const priceType = DB.meta?.priceType || 'adjclose';
    const pm = new Map(Object.entries(p));
    const dm = new Map(Object.entries(d));
    const res = (sym === 'KRW=X' || sym.startsWith('^') || priceType === 'raw')
      ? PriceSeriesNormalizer.fromRaw(pm, dm)
      : PriceSeriesNormalizer.fromAdjusted(pm, dm);
    PriceSeriesNormalizer.applyCorporateActions(sym, res);
    res.source = 'offline';
    this._offline.set(sym, res);
    return res;
  }

  /** 거래소 타임존 마감(KR 16:00 KST, US 16:30 ET) 기준 마지막 확정 거래일 YYYY-MM-DD — Yahoo 국내 시세는 약 20분 지연이라 15:30 종가 확정 뒤 여유를 둔다 */
  static lastClosedDateStr(sym) {
    const isDom = QuantUtils.isDomestic(sym);
    const tz = isDom ? 'Asia/Seoul' : 'America/New_York';
    const cutoffMin = isDom ? (16 * 60) : (16 * 60 + 30);
    const now = new Date();
    let y, m, d, hh, mm;
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(now);
      const get = (type) => parseInt(parts.find(p => p.type === type)?.value || '0', 10);
      y = get('year'); m = get('month'); d = get('day'); hh = get('hour'); mm = get('minute');
    } catch {
      const offMs = (isDom ? 9 : -5) * 3600000;
      const dt = new Date(now.getTime() + offMs);
      y = dt.getUTCFullYear(); m = dt.getUTCMonth() + 1; d = dt.getUTCDate();
      hh = dt.getUTCHours(); mm = dt.getUTCMinutes();
    }
    let utc = Date.UTC(y, m - 1, d);
    if (hh * 60 + mm < cutoffMin) utc -= 86400000;
    return new Date(utc).toISOString().slice(0, 10);
  }

  /** (a, b] 구간 내 평일(월~금) 수 */
  static countWeekdaysBetween(a, b) {
    if (!a || !b || b <= a) return 0;
    let cur = QuantUtils.parseDateUTC(a) + 86400000;
    const end = QuantUtils.parseDateUTC(b);
    if (cur > end) return 0;
    if (end - cur > 366 * 86400000) return 252;
    let cnt = 0;
    for (; cur <= end; cur += 86400000) {
      const dow = new Date(cur).getUTCDay();
      if (dow !== 0 && dow !== 6) cnt++;
    }
    return cnt;
  }

  static _holidayCache = new Map();

  /**
   * KRX 음력 명절·대체공휴일·선거일 (연도별 표). 표에 없는 연도는 고정 휴장일만 적용된다.
   *  2026: 거래소 휴장 공지·관공서 달력 기준 / 2027: 천문연 음력 날짜(설날 2/7, 부처님오신날 5/13, 추석 9/15)와
   *  대체공휴일 규칙(노동절 5/3·제헌절 7/19 포함 7일)으로 산출(거래소 연간 공지 전 — 공지가 나오면 대조할 것). 틀린 날이 있어도 그날 하루 최근 시세 보충이 늦어질 뿐이다.
   */
  static KR_EXTRA_HOLIDAYS = {
    2026: ['2026-02-16', '2026-02-17', '2026-02-18', '2026-03-02', '2026-05-25', '2026-06-03', '2026-08-17', '2026-09-24', '2026-09-25', '2026-10-05'],
    2027: ['2027-02-08', '2027-02-09', '2027-05-03', '2027-05-13', '2027-07-19', '2027-08-16', '2027-09-14', '2027-09-15', '2027-09-16', '2027-10-04', '2027-10-11', '2027-12-27']
  };

  /**
   * 거래소 휴장일(평일) 집합 — US: NYSE 정규 휴장일(관측일 규칙 포함), KR: KRX 고정 휴장일 + 연말 휴장일(주말이면 직전 평일) + KR_EXTRA_HOLIDAYS
   * 평일 휴장일을 거래일로 세면 보충할 시세가 없는데도 Yahoo 를 호출하고, 그 호출이 실패하면 '보충 실패' 경고가 잘못 뜬다.
   */
  static marketHolidays(year, kr) {
    const key = `${kr ? 'KR' : 'US'}${year}`;
    if (this._holidayCache.has(key)) return this._holidayCache.get(key);
    const set = new Set();
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
    const at = (m, d) => Date.UTC(year, m - 1, d);
    const dow = (m, d) => new Date(at(m, d)).getUTCDay();
    const add = (m, d) => set.add(iso(at(m, d)));
    if (kr) {
      [[1, 1], [3, 1], [5, 1], [5, 5], [6, 6], [8, 15], [10, 3], [10, 9], [12, 25]].forEach(([m, d]) => add(m, d));
      if (year >= 2026) add(7, 17); // 제헌절 공휴일 재지정(2026~, 거래소 휴장 공지)
      // 연말 휴장일: 12/31, 토·일요일이면 직전 평일 (예: 2028-12-29 금)
      let ye = 31;
      while (dow(12, ye) === 0 || dow(12, ye) === 6) ye--;
      add(12, ye);
      (this.KR_EXTRA_HOLIDAYS[year] || []).forEach(s => set.add(s));
    } else {
      const DAY = 86400000;
      const observed = (m, d, satToFri = true) => {
        const w = dow(m, d);
        if (w === 6) { if (satToFri) set.add(iso(at(m, d) - DAY)); } else if (w === 0) set.add(iso(at(m, d) + DAY)); else add(m, d);
      };
      const nth = (m, w, n) => 1 + ((w - dow(m, 1) + 7) % 7) + (n - 1) * 7;
      const lastW = (m, w) => { const L = new Date(Date.UTC(year, m, 0)).getUTCDate(); return L - ((dow(m, L) - w + 7) % 7); };
      observed(1, 1, false); // 1/1 이 토요일이면 전년 12/31 은 휴장하지 않음(NYSE 규칙)
      if (year >= 1998) add(1, nth(1, 1, 3));
      add(2, nth(2, 1, 3));
      const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
      const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
      const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, mm = Math.floor((a + 11 * h + 22 * l) / 451);
      const em = Math.floor((h + l - 7 * mm + 114) / 31), ed = ((h + l - 7 * mm + 114) % 31) + 1;
      set.add(iso(at(em, ed) - 2 * DAY)); // Good Friday
      add(5, lastW(5, 1));
      if (year >= 2022) observed(6, 19);
      observed(7, 4);
      add(9, nth(9, 1, 1));
      add(11, nth(11, 4, 4));
      observed(12, 25);
    }
    this._holidayCache.set(key, set);
    return set;
  }

  /** (a, b] 구간 내 해당 거래소 거래일 수 (평일 − 휴장일) */
  static countTradingDaysBetween(sym, a, b) {
    if (!a || !b || b <= a) return 0;
    const kr = QuantUtils.isDomestic(sym);
    let cur = QuantUtils.parseDateUTC(a) + 86400000;
    const end = QuantUtils.parseDateUTC(b);
    if (cur > end) return 0;
    if (end - cur > 366 * 86400000) return 252;
    let cnt = 0;
    for (; cur <= end; cur += 86400000) {
      const dt = new Date(cur);
      const dw = dt.getUTCDay();
      if (dw === 0 || dw === 6) continue;
      const ds = dt.toISOString().slice(0, 10);
      if (this.marketHolidays(dt.getUTCFullYear(), kr).has(ds)) continue;
      cnt++;
    }
    return cnt;
  }

  /** 대상 자산군(US/KR)의 마감 거래일 기준으로 오프라인 DB 보충 필요 여부 판단 */
  static needsRecentTail(keys, endMonth) {
    const dbLast = this._offlineDB()?.meta?.lastDate || '';
    if (!dbLast) return true;
    if (`${endMonth}-31` <= dbLast) return false;
    const arr = Array.isArray(keys) ? keys : [];
    const hasUS = arr.some(k => !QuantUtils.isDomestic(k));
    const hasKR = arr.some(k => QuantUtils.isDomestic(k));
    const refSyms = [];
    if (hasUS || !hasKR) refSyms.push('SPY');
    if (hasKR) refSyms.push('005930.KS');
    return refSyms.some(rs => this.countTradingDaysBetween(rs, dbLast, this.lastClosedDateStr(rs)) > 0);
  }

  static _tail = new Map();
  static _tailInflight = new Map();
  /** 최근 마감일이 아직 빠진 응답의 메모 유효 시간 — 지나면 다음 실행 때 다시 받는다 */
  static TAIL_INCOMPLETE_MEMO_MS = 10 * 60 * 1000;

  /** 받은 시세가 기준 마감일까지 빠진 거래일 없이 닿는지 (Yahoo 는 마감 직후 새 일봉을 늦게 올릴 때가 있음) */
  static _coversCutoff(sym, priceMap, cutoff) {
    let last = '';
    priceMap.forEach((v, d) => { if (d <= cutoff && d > last) last = d; });
    return !!last && this.countTradingDaysBetween(sym, last, cutoff) <= 0;
  }

  /** force=true: 메모리(_tail)·IndexedDB 캐시를 건너뛰고 다시 수신 (🔄 재분석 버튼용) */
  static async withRecentTail(ticker, off, { force = false } = {}) {
    const sym = this.resolveSymbol(ticker);
    const prev = this._tail.get(sym);
    const cutoff = this.lastClosedDateStr(sym);
    // 메모는 같은 마감 기준일 안에서만 재사용 — 페이지를 열어 둔 채 장 마감이 지나면 새 거래일을 다시 보충
    // 최근 마감일이 아직 빠진 보충분은 짧게만 재사용해, 데이터가 올라오면 새로고침 없이도 반영되게 함
    if (prev && !force && prev.tailCutoff === cutoff && (prev.tailComplete !== false || Date.now() - (prev.tailFetchedAt || 0) < this.TAIL_INCOMPLETE_MEMO_MS)) return prev;
    // 같은 종목·마감일 보충이 이미 진행 중이면(예: 로드 직후 타이밍 자동 보충과 백테스트가 동시에 ^GSPC 요청) 그 결과를 공유
    const key = `${sym}|${cutoff}`;
    if (!force && this._tailInflight.has(key)) return this._tailInflight.get(key);
    const job = this._fetchRecentTail(sym, off, prev, cutoff, force);
    if (!force) this._tailInflight.set(key, job);
    try { return await job; } finally { if (this._tailInflight.get(key) === job) this._tailInflight.delete(key); }
  }

  static async _fetchRecentTail(sym, off, prev, cutoff, force) {
    const dates = Array.from(off.priceMap.keys());
    const last = dates[dates.length - 1];
    const base = { ...off, asOf: last, tailAdded: 0, tailFailed: false, tailCutoff: cutoff };
    if (this.countTradingDaysBetween(sym, last, cutoff) <= 0) { this._tail.set(sym, base); return base; }

    const cacheKey = `tail_${sym}_${last}_${cutoff}_v18`;
    let y = null;
    const cached = force ? null : await QuantDataCache.get(cacheKey);
    if (cached) y = { priceMap: new Map(cached.p), divMap: new Map(cached.d) };
    else {
      const from = Math.floor(QuantUtils.parseDateUTC(last) / 1000) - 30 * 86400;
      // 30분 단위 정규화(Worker 캐시 적중). 강제 갱신은 분 단위로 바꿔 중간 캐시도 우회
      const to = force ? Math.ceil(Date.now() / 60000) * 60 : Math.ceil(Date.now() / 1800000) * 1800;
      y = await YahooFinanceFetcher.fetchRange(sym, from, to);
      if (!y) y = await YahooFinanceFetcher.fetchRange(sym, from, to);
      if (y && !y.viaPublicProxy && this._coversCutoff(sym, y.priceMap, cutoff)) await QuantDataCache.set(cacheKey, { p: Array.from(y.priceMap.entries()), d: Array.from(y.divMap.entries()) });
    }
    const ratios = [];
    if (y) y.priceMap.forEach((v, d) => { if (d <= last && off.priceMap.has(d)) ratios.push(v / off.priceMap.get(d)); });
    if (!y || ratios.length === 0) {
      // 다시 받기가 실패하면 이전에 받아 둔 보충분을 유지하고 실패만 표시
      if (prev && prev.tailAdded > 0) return { ...prev, refreshFailed: true };
      return { ...base, tailFailed: true };
    }
    ratios.sort((a, b) => a - b);
    const med = ratios[Math.floor(ratios.length / 2)];
    const q25 = ratios[Math.floor(ratios.length * 0.25)];
    const q75 = ratios[Math.floor(ratios.length * 0.75)];
    const tightShift = ratios.length >= 5 && (q75 - q25) < 0.003 && Math.abs(med - 1) > 0.001 && Math.abs(med - 1) < 0.05;
    // 지수·환율은 배당·분할로 소급 조정되는 일이 없다 → 과거를 늘리거나 줄이지 않고, 최근 값이 과거와 크게 어긋나면 잘못 받은 것으로 본다
    const neverAdjusted = sym === 'KRW=X' || sym.startsWith('^');
    if (neverAdjusted && Math.abs(med - 1) > 0.02) {
      if (prev && prev.tailAdded > 0) return { ...prev, refreshFailed: true };
      return { ...base, tailFailed: true };
    }
    const scale = !neverAdjusted && (Math.abs(med - 1) > 0.02 || tightShift) ? med : 1;
    const pm = new Map(), dm = new Map();
    off.priceMap.forEach((v, d) => pm.set(d, v * scale));
    off.divMap.forEach((v, d) => dm.set(d, v * scale));
    let added = 0, asOf = last;
    Array.from(y.priceMap.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([d, v]) => {
      if (d > last && d <= cutoff) { pm.set(d, v); added++; asOf = d; }
    });
    y.divMap.forEach((v, d) => { if (d > last && d <= cutoff) dm.set(d, v); });
    const res = { priceMap: pm, divMap: dm, source: added ? 'offline+yahoo' : off.source, asOf, tailAdded: added, tailFailed: false, rescaled: scale !== 1, tailCutoff: cutoff, tailComplete: this.countTradingDaysBetween(sym, asOf, cutoff) <= 0, tailFetchedAt: Date.now() };
    this._tail.set(sym, res);
    return res;
  }

  static async fetchChartData(ticker, startYear, endYear, { offlineOnly = false, force = false } = {}) {
    const off = this.getOfflineFull(ticker);
    if (off) {
      const full = offlineOnly ? off : await this.withRecentTail(ticker, off, { force });
      const f = PriceSeriesNormalizer.filterYears(full, startYear, endYear);
      if (f.priceMap.size > 0) return f;
    }
    if (offlineOnly) return null;

    const caSym = this.resolveSymbol(ticker);
    // 키에 마감 기준일을 넣어, 다음 거래일이 마감되면 어제 받은 시세를 24시간까지 재사용하지 않게 함
    const reqCutoff = [this.lastClosedDateStr(caSym), `${endYear}-12-31`].sort()[0];
    const cacheKey = `${ticker}_${startYear}_${endYear}_${reqCutoff}_v18`;
    const cached = force ? null : await QuantDataCache.get(cacheKey);
    if (cached) {
      // 이전 버전이 저장한 캐시에도 기업행위 보정 적용 (이미 보정된 시세에는 효과 없음)
      return PriceSeriesNormalizer.applyCorporateActions(caSym, {
        priceMap: new Map(cached.priceMapEntries), divMap: new Map(cached.divMapEntries),
        source: cached.source, divsMissing: !!cached.divsMissing
      });
    }

    let res = null;
    if (typeof location !== 'undefined' && ['localhost', '127.0.0.1'].includes(location.hostname)) {
      res = await this.fetchLocalApi(ticker, startYear, endYear);
    }
    const provider = typeof document !== 'undefined' ? (document.getElementById('apiProvider')?.value || 'yahoo_fallback') : 'yahoo_fallback';
    const polygonKey = typeof document !== 'undefined' ? document.getElementById('polygonApiKey')?.value?.trim() : '';
    const finnhubKey = typeof document !== 'undefined' ? document.getElementById('finnhubApiKey')?.value?.trim() : '';
    if (!res && provider === 'polygon' && polygonKey) res = await this.fetchPolygonData(ticker, startYear, endYear, polygonKey);
    if (!res && provider === 'finnhub' && finnhubKey) res = await this.fetchFinnhubData(ticker, startYear, endYear, finnhubKey);
    if (!res) res = await YahooFinanceFetcher.fetchChartData(ticker, startYear, endYear, { force });

    if (res && res.priceMap.size > 0) PriceSeriesNormalizer.applyCorporateActions(caSym, res);
    if (res && res.priceMap.size > 0) {
      if (!res.viaPublicProxy && this._coversCutoff(caSym, res.priceMap, reqCutoff)) {
        await QuantDataCache.set(cacheKey, {
          priceMapEntries: Array.from(res.priceMap.entries()),
          divMapEntries: Array.from(res.divMap.entries()),
          source: res.source, divsMissing: !!res.divsMissing
        });
      }
      return res;
    }
    return null;
  }

  static async fetchLocalApi(ticker, startYear, endYear) {
    try {
      const sym = this.resolveSymbol(ticker);
      const url = `/api/chart?ticker=${encodeURIComponent(sym)}&startYear=${startYear}&endYear=${endYear}`;
      const { ok, data } = await QuantUtils.fetchJson(url, { timeout: 3000 });
      if (!ok || !data) return null;
      if (data.status !== 'ok' || !data.priceMap || Object.keys(data.priceMap).length === 0) return null;
      const pm = new Map(Object.entries(data.priceMap));
      const dm = new Map(Object.entries(data.divMap || {}));
      const res = data.priceType === 'raw' ? PriceSeriesNormalizer.fromRaw(pm, dm) : PriceSeriesNormalizer.fromAdjusted(pm, dm);
      res.source = 'local_api';
      return res;
    } catch { return null; }
  }

  static _polygonAllowed() {
    const now = Date.now();
    this._polyTimes = this._polyTimes.filter(t => now - t < 60000);
    if (this._polyTimes.length >= 5) return false;
    this._polyTimes.push(now);
    return true;
  }

  static async fetchPolygonData(ticker, startYear, endYear, apiKey) {
    const raw = this.resolveSymbol(ticker);
    if (QuantUtils.isDomestic(raw) || raw === '^TYX') return null;
    const isFx = raw === 'KRW=X';
    const isIndex = raw.startsWith('^');
    const sym = isFx ? 'C:USDKRW' : (isIndex ? this.POLYGON_INDEX[raw] : raw);
    if (!sym) return null;
    try {
      if (!this._polygonAllowed()) return null;
      const url = `https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(sym)}/range/1/day/${startYear}-01-01/${endYear}-12-31?adjusted=true&sort=asc&limit=50000&apiKey=${encodeURIComponent(apiKey)}`;
      const { ok, data: json } = await QuantUtils.fetchJson(url, { timeout: 10000 });
      if (!ok || !json) return null;
      if (!json.results || json.results.length === 0) return null;
      const pm = new Map();
      json.results.forEach(it => { if (it.c > 0) pm.set(new Date(it.t).toISOString().split('T')[0], it.c); });
      const dm = new Map();
      let divsMissing = false;
      if (!isFx && !isIndex) {
        if (this._polygonAllowed()) {
          try {
            const du = `https://api.polygon.io/v3/reference/dividends?ticker=${encodeURIComponent(sym)}&limit=1000&order=asc&apiKey=${encodeURIComponent(apiKey)}`;
            const { ok: dOk, data: dj } = await QuantUtils.fetchJson(du, { timeout: 10000 });
            if (dOk && dj) {
              (dj.results || []).forEach(x => { if (x.ex_dividend_date && x.cash_amount > 0) dm.set(x.ex_dividend_date, (dm.get(x.ex_dividend_date) || 0) + x.cash_amount); });
            } else divsMissing = true;
          } catch { divsMissing = true; }
        } else divsMissing = true;
      }
      const res = PriceSeriesNormalizer.fromRaw(pm, dm);
      res.source = 'polygon';
      res.divsMissing = divsMissing;
      return res;
    } catch (e) {
      console.warn(`[Polygon] ${ticker} 실패 → 다음 소스로 전환`, e);
      return null;
    }
  }

  static async fetchFinnhubData(ticker, startYear, endYear, apiKey) {
    const sym = this.resolveSymbol(ticker);
    if (sym.startsWith('^') || QuantUtils.isDomestic(sym) || sym === 'KRW=X') return null;
    try {
      const from = Math.floor(Date.UTC(startYear, 0, 1) / 1000);
      const to = Math.floor(Date.UTC(endYear, 11, 31, 23, 59) / 1000);
      const url = `https://finnhub.io/api/v1/stock/candle?symbol=${encodeURIComponent(sym)}&resolution=D&from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;
      const { ok, data: json } = await QuantUtils.fetchJson(url, { timeout: 10000 });
      if (!ok || !json) return null;
      if (json.s !== 'ok' || !json.c) return null;
      const pm = new Map();
      json.t.forEach((ts, i) => { if (json.c[i] > 0) pm.set(new Date(ts * 1000).toISOString().split('T')[0], json.c[i]); });
      const dm = new Map();
      let divsMissing = false;
      try {
        const du = `https://finnhub.io/api/v1/stock/dividend?symbol=${encodeURIComponent(sym)}&from=${startYear}-01-01&to=${endYear}-12-31&token=${encodeURIComponent(apiKey)}`;
        const { ok: dOk, data: dj } = await QuantUtils.fetchJson(du, { timeout: 8000 });
        if (dOk) {
          if (Array.isArray(dj)) dj.forEach(x => { if (x.date && x.amount > 0) dm.set(x.date, (dm.get(x.date) || 0) + x.amount); });
          else divsMissing = true;
        } else divsMissing = true;
      } catch { divsMissing = true; }
      const res = PriceSeriesNormalizer.fromRaw(pm, dm);
      res.source = 'finnhub';
      res.divsMissing = divsMissing;
      return res;
    } catch (e) {
      console.warn(`[Finnhub] ${ticker} 실패 → 다음 소스로 전환`, e);
      return null;
    }
  }
}

class YahooFinanceFetcher {
  static _parse(json, expectedSym = null) {
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error('empty');
    if (expectedSym && result.meta?.symbol) {
      const got = String(result.meta.symbol).toUpperCase();
      const exp = String(expectedSym).toUpperCase();
      if (got !== exp) throw new Error(`symbol_mismatch:${got}!=${exp}`);
    }
    const ts = result.timestamp || [];
    const closes = result.indicators?.quote?.[0]?.close || [];
    const adj = result.indicators?.adjclose?.[0]?.adjclose || [];
    const pm = new Map(), am = new Map(), dm = new Map();
    const off = Number(result.meta?.gmtoffset) || 0;
    const tzName = result.meta?.exchangeTimezoneName;
    let dtf = null;
    if (tzName && typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      try { dtf = new Intl.DateTimeFormat('en-CA', { timeZone: tzName, year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { dtf = null; }
    }
    const localDate = (t) => {
      if (dtf) {
        try {
          const parts = dtf.formatToParts(new Date(t * 1000));
          const get = (tp) => parts.find(p => p.type === tp)?.value;
          const y = get('year'), m = get('month'), d = get('day');
          if (y && m && d) return `${y}-${m}-${d}`;
        } catch { /* fallback to gmtoffset */ }
      }
      return new Date((t + off) * 1000).toISOString().split('T')[0];
    };
    ts.forEach((t, i) => {
      const d = localDate(t);
      if (closes[i] > 0) pm.set(d, closes[i]);
      if (adj[i] > 0) am.set(d, adj[i]);
    });
    Object.values(result.events?.dividends || {}).forEach(div => {
      if (div.amount > 0 && div.date) {
        const d = localDate(div.date);
        dm.set(d, (dm.get(d) || 0) + div.amount);
      }
    });
    let res;
    if (pm.size >= 3) res = PriceSeriesNormalizer.fromRaw(pm, dm);
    else if (am.size >= 3) res = PriceSeriesNormalizer.fromAdjusted(am, dm);
    else throw new Error('insufficient');
    if (res.priceMap.size < 3) throw new Error('insufficient');
    res.source = 'yahoo';
    return res;
  }

  static async fetchChartData(ticker, startYear, endYear, { force = false } = {}) {
    const sym = MarketDataFetcher.resolveSymbol(ticker);
    const p1 = Math.floor(Date.UTC(startYear, 0, 1) / 1000) - 14 * 86400;
    const yearEnd = Math.floor(Date.UTC(endYear, 11, 31, 23, 59) / 1000);
    // 🔄 강제 갱신: 요청 URL 의 끝 시각을 분 단위 현재 시각으로 바꿔 전용 Worker 의 30분 응답 캐시도 우회
    // (오프라인 DB 에 없는 ^VIX/^VXN 등은 withRecentTail 을 거치지 않으므로 여기서 처리)
    const p2 = force ? Math.min(yearEnd, Math.ceil(Date.now() / 60000) * 60) : yearEnd;
    const res = await this.fetchRange(sym, p1, p2);
    if (!res) return null;
    const cutoff = MarketDataFetcher.lastClosedDateStr(sym);
    for (const d of Array.from(res.priceMap.keys())) { if (d > cutoff) res.priceMap.delete(d); }
    for (const d of Array.from(res.divMap.keys())) { if (d > cutoff) res.divMap.delete(d); }
    if (res.priceMap.size < 20) return null;
    return res;
  }

  static async fetchRange(sym, p1, p2) {
    const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d&events=div%2Csplit`;
    const workerUrl = `${GLOBAL_QUANT_CONFIG.CORS_WORKER_PROXY}${encodeURIComponent(yahooUrl)}`;
    const allowPublic = typeof document !== 'undefined' && !!document.getElementById('allowPublicProxy')?.checked;
    const fallbacks = allowPublic
      ? [
          `https://api.allorigins.win/raw?url=${encodeURIComponent(yahooUrl)}`,
          `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(yahooUrl)}`,
          yahooUrl
        ]
      : [yahooUrl];
    const attempt = async (u, isPublic = false) => {
      const r = await QuantUtils.fetchJson(u, { timeout: 7000 });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const parsed = this._parse(r.data, sym);
      parsed.viaPublicProxy = isPublic;
      return parsed;
    };
    try {
      return await attempt(workerUrl, false);
    } catch {
      const isPub = (u) => u.includes('api.allorigins.win') || u.includes('api.codetabs.com');
      try {
        if (typeof Promise.any === 'function') return await Promise.any(fallbacks.map(u => attempt(u, isPub(u))));
        for (const u of fallbacks) { try { return await attempt(u, isPub(u)); } catch { /* next */ } }
      } catch { /* all failed */ }
    }
    console.warn(`[Yahoo] ${sym}: 모든 프록시 수신 실패`);
    return null;
  }
}

/* ----------------------------------------------------------------------------
 * 데이터 파이프라인 / 달력
 * -------------------------------------------------------------------------- */
class DataPipeline {
  static expandRequired(keys) {
    const set = new Set();
    const add = (k) => {
      if (!k || set.has(k)) return;
      set.add(k);
      const c = TICKER_UNIVERSE[k];
      if (c) { if (c.base) add(c.base); if (c.altBase) add(c.altBase); }
    };
    keys.forEach(add);
    return Array.from(set);
  }

  static async load(keys, startYear, endYear, { offlineOnly = false, onProgress = null } = {}) {
    const all = this.expandRequired(keys);
    const raw = {};
    const failed = [];
    let done = 0;
    const queue = all.slice();
    const worker = async () => {
      while (queue.length) {
        const k = queue.shift();
        try {
          const r = await MarketDataFetcher.fetchChartData(k, startYear, endYear, { offlineOnly });
          if (r && r.priceMap.size > 0) raw[k] = r; else failed.push(k);
        } catch { failed.push(k); }
        done++;
        if (onProgress) onProgress(done / (all.length + 1));
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, all.length || 1) }, worker));
    const fx = await MarketDataFetcher.fetchChartData('KRW=X', startYear, endYear, { offlineOnly });
    if (onProgress) onProgress(1);
    return { raw, fx, failed, keys: all };
  }
}

class CalendarBuilder {
  static build(raw, strategyAssets, startBound) {
    const useUS = strategyAssets.length === 0 || strategyAssets.some(a => !QuantUtils.isDomestic(a));
    const set = new Set();
    for (const [k, ds] of Object.entries(raw)) {
      if (QuantUtils.isDomestic(k) === useUS) continue;
      ds.priceMap.forEach((v, d) => { if (d >= startBound) set.add(d); });
    }
    if (useUS && FactorData.available() && strategyAssets.some(a => TICKER_UNIVERSE[a]?.proxyType === 'factor')) {
      const fRange = FactorData.dateRange();
      let maxDate = fRange ? fRange[1] : '';
      if (set.size > 0) {
        let m = '';
        for (const d of set) if (d > m) m = d;
        if (m) maxDate = m;
      }
      const fDates = FactorData.allDates();
      for (let i = 0; i < fDates.length; i++) {
        const d = fDates[i];
        if (d < startBound) continue;
        if (d > maxDate) break;
        set.add(d);
      }
    }
    if (set.size === 0) {
      for (const ds of Object.values(raw)) ds.priceMap.forEach((v, d) => { if (d >= startBound) set.add(d); });
    }
    return { dates: Array.from(set).sort(), calendar: useUS ? 'US' : 'KR' };
  }
}

/* ----------------------------------------------------------------------------
 * 수치 해석 (OLS / HAC)
 * -------------------------------------------------------------------------- */
class QROLSMatrixSolver {
  static solve(X, Y) {
    const m = X.length;
    if (m === 0) return null;
    const n = X[0].length;
    if (m < n) return null;
    const R = X.map(row => Array.from(row));
    const b = Array.from(Y);
    for (let k = 0; k < n; k++) {
      let norm = 0;
      for (let i = k; i < m; i++) norm += R[i][k] * R[i][k];
      norm = Math.sqrt(norm);
      if (norm === 0) continue;
      const alpha = R[k][k] >= 0 ? -norm : norm;
      const u1 = R[k][k] - alpha;
      const v = new Float64Array(m - k);
      v[0] = 1;
      let vv = 1;
      for (let i = k + 1; i < m; i++) { v[i - k] = R[i][k] / u1; vv += v[i - k] * v[i - k]; }
      const tau = 2 / Math.max(1e-12, vv);
      for (let j = k; j < n; j++) {
        let dot = 0;
        for (let i = k; i < m; i++) dot += v[i - k] * R[i][j];
        for (let i = k; i < m; i++) R[i][j] -= tau * v[i - k] * dot;
      }
      let dotB = 0;
      for (let i = k; i < m; i++) dotB += v[i - k] * b[i];
      for (let i = k; i < m; i++) b[i] -= tau * v[i - k] * dotB;
    }
    const x = new Float64Array(n);
    for (let i = n - 1; i >= 0; i--) {
      if (Math.abs(R[i][i]) < 1e-12) return null;
      let sum = b[i];
      for (let j = i + 1; j < n; j++) sum -= R[i][j] * x[j];
      x[i] = sum / R[i][i];
    }
    return x;
  }
}

class MatrixMath {
  static multiply(A, B) {
    const m = A.length, n = A[0].length, p = B[0].length;
    const C = Array.from({ length: m }, () => new Float64Array(p));
    for (let i = 0; i < m; i++) for (let k = 0; k < n; k++) {
      const a = A[i][k];
      if (a !== 0) for (let j = 0; j < p; j++) C[i][j] += a * B[k][j];
    }
    return C;
  }

  static invertSymmetric(A) {
    const n = A.length;
    const L = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let k = 0; k < j; k++) s += L[i][k] * L[j][k];
      if (i === j) {
        const v = A[i][i] - s;
        if (v <= 1e-18) return null;
        L[i][j] = Math.sqrt(v);
      } else L[i][j] = (A[i][j] - s) / L[j][j];
    }
    const invL = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
      invL[i][i] = 1 / L[i][i];
      for (let j = i + 1; j < n; j++) {
        let s = 0;
        for (let k = i; k < j; k++) s -= L[j][k] * invL[k][i];
        invL[j][i] = s / L[j][j];
      }
    }
    const inv = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
      let s = 0;
      for (let k = j; k < n; k++) s += invL[k][i] * invL[k][j];
      inv[i][j] = s; inv[j][i] = s;
    }
    return inv;
  }
}

class NeweyWestHACEngine {
  static compute(X, e) {
    const T = X.length, K = X[0].length;
    if (T <= K) return null;
    const L = Math.max(1, Math.floor(4 * Math.pow(T / 100, 2 / 9)));
    const XtX = Array.from({ length: K }, () => new Float64Array(K));
    for (let t = 0; t < T; t++) for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) XtX[i][j] += X[t][i] * X[t][j];
    const inv = MatrixMath.invertSymmetric(XtX);
    if (!inv) return null;
    const S = Array.from({ length: K }, () => new Float64Array(K));
    for (let t = 0; t < T; t++) for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) S[i][j] += (e[t] * X[t][i]) * (e[t] * X[t][j]);
    for (let l = 1; l <= L; l++) {
      const w = 1 - l / (L + 1);
      for (let t = l; t < T; t++) for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) {
        const g = (e[t] * X[t][i]) * (e[t - l] * X[t - l][j]);
        const g2 = (e[t] * X[t][j]) * (e[t - l] * X[t - l][i]);
        S[i][j] += w * (g + g2);
      }
    }
    const V = MatrixMath.multiply(MatrixMath.multiply(inv, S), inv);
    const se = new Float64Array(K);
    for (let k = 0; k < K; k++) se[k] = Math.sqrt(Math.max(1e-18, V[k][k]));
    return { se, maxLag: L };
  }
}

/* ----------------------------------------------------------------------------
 * 백필 합성 엔진
 * -------------------------------------------------------------------------- */
class MultiFactorSynthesisEngine {
  static process(raw, dates) {
    const N = dates.length;
    const prices = {}, divs = {}, firstReal = {}, synthInfo = {}, firstValid = {};
    const months = dates.map(d => QuantUtils.monthOf(d));
    const isMonthEnd = (i) => (i === N - 1) ? parseInt(dates[i].substring(8, 10), 10) >= 25 : months[i + 1] !== months[i];
    const isQuarterEnd = (i) => (months[i] % 3 === 0) && isMonthEnd(i);
    const rfArr = new Float64Array(N);
    for (let i = 0; i < N; i++) rfArr[i] = HistoricalInterestRates.rfDaily(dates[i]);

    for (const [key, ds] of Object.entries(raw)) {
      const P = new Float64Array(N), D = new Float64Array(N);
      const entries = Array.from(ds.priceMap.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      let j = 0, last = 0, fr = -1;
      for (let i = 0; i < N; i++) {
        while (j < entries.length && entries[j][0] <= dates[i]) { last = entries[j][1]; j++; }
        P[i] = last;
        if (fr < 0 && last > 0) fr = i;
      }
      for (const [d, a] of ds.divMap.entries()) {
        const k = QuantUtils.lowerBound(dates, d);
        if (k > 0 && k < N && QuantUtils.daysBetween(d, dates[k]) <= 10 && P[k - 1] > 0) D[k] += a;
      }
      prices[key] = P; divs[key] = D; firstReal[key] = fr;
    }

    for (const key of Object.keys(prices)) {
      const yf = INDEX_DIVIDEND_YIELD[MarketDataFetcher.resolveSymbol(key)];
      if (!yf) continue;
      const P = prices[key], D = divs[key];
      for (let i = 1; i < N; i++) {
        if (P[i - 1] > 0 && isQuarterEnd(i)) D[i] += P[i - 1] * yf(parseInt(dates[i].substring(0, 4), 10)) / 4;
      }
    }

    const done = new Set();
    const visit = (k) => {
      if (done.has(k)) return;
      done.add(k);
      const c = TICKER_UNIVERSE[k];
      if (c?.base && prices[c.base]) visit(c.base);
      if (c?.altBase && prices[c.altBase]) visit(c.altBase);
      this._synthesize(k, { prices, divs, firstReal, synthInfo, dates, N, rfArr, isMonthEnd, isQuarterEnd });
    };
    Object.keys(prices).forEach(visit);

    for (const k of Object.keys(prices)) {
      const P = prices[k];
      let fv = -1;
      for (let i = 0; i < N; i++) if (P[i] > 0) { fv = i; break; }
      firstValid[k] = fv;
    }
    return { prices, divs, firstReal, firstValid, synthInfo };
  }

  static _baseStep(ctx, bk, i) {
    const P = ctx.prices[bk], D = ctx.divs[bk];
    if (!P || !(P[i] > 0 && P[i + 1] > 0)) return null;
    return { tr: (P[i + 1] + D[i + 1]) / P[i] - 1, q: D[i + 1] / P[i] };
  }

  static _backfill(P, D, real, minIdx, stepFn) {
    let i;
    for (i = real - 1; i >= minIdx; i--) {
      const st = stepFn(i);
      if (!st || !isFinite(st.r)) break;
      const boundary = (i + 1 === real);
      const qStep = (!boundary && st.q > 0 && 1 + st.r - st.q <= 0.05) ? 0 : st.q;
      const denom = 1 + st.r - (boundary ? 0 : qStep);
      if (!(denom > 1e-6)) break;
      P[i] = (P[i + 1] + (boundary ? D[i + 1] : 0)) / denom;
      if (!boundary) D[i + 1] = qStep > 0 ? qStep * P[i] : 0;
    }
    return i + 1;
  }

  static _synthesize(k, ctx) {
    const cfg = TICKER_UNIVERSE[k];
    if (!cfg) return;
    const { prices, divs, firstReal, synthInfo, dates, N, rfArr } = ctx;
    const P = prices[k], D = divs[k];

    if (cfg.proxyType === 'index_direct') {
      let f = 1;
      const dailyFee = cfg.fee / GLOBAL_QUANT_CONFIG.TRADING_DAYS;
      for (let i = 0; i < N; i++) { P[i] *= f; D[i] *= f; f *= (1 - dailyFee); }
      return;
    }
    if (!cfg.allowBackfill) return;
    const real = firstReal[k];
    if (real <= 0) return;
    const minIdx = QuantUtils.lowerBound(dates, (cfg.backfillMinDate || '1985-01') + '-01');
    if (minIdx >= real) return;
    const TD = GLOBAL_QUANT_CONFIG.TRADING_DAYS;
    let from = real, info = null;

    if (cfg.proxyType === 'index_tracking') {
      const usedBases = new Set();
      from = this._backfill(P, D, real, minIdx, (i) => {
        let bk = cfg.base, b = this._baseStep(ctx, cfg.base, i);
        if (!b && cfg.altBase) { bk = cfg.altBase; b = this._baseStep(ctx, cfg.altBase, i); }
        if (!b) return null;
        usedBases.add(bk);
        const feeDiff = (cfg.fee - (TICKER_UNIVERSE[bk]?.fee || 0)) / TD;
        return { r: b.tr - feeDiff, q: b.q };
      });
      const baseNames = Array.from(usedBases).join(', ') || cfg.base;
      // 추종 지수가 다른 자산(SMH: 상장 후에도 ^SOX 와 연 5~6% 어긋남)은 '같은 지수의 실데이터'가 아니므로 모델 추정으로 분류
      info = cfg.proxyIndex
        ? { method: 'proxy_index', label: `비슷한 다른 지수로 대신 계산 (${baseNames} 총수익 − 보수 차이, 실제 ${k}와 해마다 몇 %p씩 차이)` }
        : { method: 'index_tracking', label: `기초지수 총수익 추종 (${baseNames}) − 보수 차이` };
    } else if (cfg.proxyType === 'leveraged') {
      const lev = cfg.leverage;
      const baseFee = TICKER_UNIVERSE[cfg.base]?.fee || 0;
      let ySum = 0;
      for (let i = real + 1; i < N; i++) if (D[i] > 0 && P[i - 1] > 0) ySum += D[i] / P[i - 1];
      const yrs = Math.max(0.5, QuantUtils.daysBetween(dates[real], dates[N - 1]) / 365.25);
      const realYieldAnn = Math.min(0.04, ySum / yrs);
      from = this._backfill(P, D, real, minIdx, (i) => {
        const b = this._baseStep(ctx, cfg.base, i);
        if (!b) return null;
        const rfD = rfArr[i + 1];
        const fin = lev > 0
          ? (lev - 1) * (rfD + cfg.swapSpread / TD)
          : -((Math.abs(lev) + 1) * rfD - Math.abs(lev) * cfg.swapSpread / TD);
        const netExp = (cfg.fee - lev * baseFee) / TD;
        const teDrag = (cfg.trackingError || 0) / TD;
        const r = Math.max(-0.999, lev * b.tr - fin - netExp - teDrag);
        let q = 0;
        if (ctx.isQuarterEnd(i + 1)) {
          const qCand = lev < 0 ? Math.max(0, rfD * TD - cfg.fee) / 4 : realYieldAnn / 4;
          if (qCand > 0 && 1 + r - qCand > 0.05) q = qCand;
        }
        return { r, q };
      });
      info = { method: 'leveraged', label: `${cfg.base} 일간 총수익 × ${lev}배 − 조달비용(T-Bill+스프레드) − 보수·추종비용(이론 분배 반영)` };
    } else if (cfg.proxyType === 'bond_duration') {
      const Y = prices[cfg.base];
      if (!Y) return;
      const modDurTheory = (yieldPct) => {
        const y = Math.max(0.005, yieldPct / 100);
        return (1 / y) * (1 - Math.pow(1 + y / 2, -50));
      };
      const baseTheory = modDurTheory(3.8);
      const convexAt = (yieldPct) => {
        const ratio = modDurTheory(yieldPct) / baseTheory;
        return 330 * ratio * ratio;
      };
      let sxx = 0, sxy = 0, n = 0, sse = 0, sst = 0, sy = 0;
      const obs = [];
      for (let i = real; i < N - 1; i++) {
        if (!(P[i] > 0 && P[i + 1] > 0 && Y[i] > 0 && Y[i + 1] > 0)) continue;
        const dy = (Y[i + 1] - Y[i]) / 100;
        const tr = (P[i + 1] + D[i + 1]) / P[i] - 1;
        const cEff = convexAt(Y[i]);
        const yv = tr - Y[i] / 100 / TD + cfg.fee / TD - 0.5 * cEff * dy * dy;
        const x = -modDurTheory(Y[i]) * dy;
        obs.push([x, yv]);
        sxx += x * x; sxy += x * yv; n++; sy += yv;
      }
      let durScale = 1.0;
      if (n >= 250 && sxx > 0) durScale = Math.min(1.4, Math.max(0.6, sxy / sxx));
      const my = n ? sy / n : 0;
      obs.forEach(([x, y]) => { sse += (y - durScale * x) ** 2; sst += (y - my) ** 2; });
      const baseDur = durScale * baseTheory;

      from = this._backfill(P, D, real, minIdx, (i) => {
        if (!(Y[i] > 0 && Y[i + 1] > 0)) return null;
        const dy = (Y[i + 1] - Y[i]) / 100;
        const y = Y[i] / 100;
        const dEff = Math.min(25, Math.max(6, durScale * modDurTheory(Y[i])));
        const cEff = convexAt(Y[i]);
        return {
          r: Math.max(-0.95, -dEff * dy + 0.5 * cEff * dy * dy + y / TD - cfg.fee / TD),
          q: ctx.isMonthEnd(i + 1) ? y / 12 : 0
        };
      });
      info = { method: 'bond_duration', label: `30년물 금리(^TYX) 동적 듀레이션·볼록성 모델 (3.8% 기준 D=${baseDur.toFixed(1)}, 동적 볼록성, 이표 월분배)`, duration: baseDur, durScale, r2: sst > 0 ? 1 - sse / sst : 0, n };
    } else if (cfg.proxyType === 'factor') {
      if (!FactorData.available()) {
        if (cfg.altBase && prices[cfg.altBase]) {
          from = this._backfill(P, D, real, minIdx, (i) => {
            const b = this._baseStep(ctx, cfg.altBase, i);
            if (!b) return null;
            const feeDiff = (cfg.fee - (TICKER_UNIVERSE[cfg.altBase]?.fee || 0)) / TD;
            return { r: b.tr - feeDiff, q: b.q };
          });
          info = { method: 'proxy_index', label: `비슷한 다른 지수로 대신 계산 (${cfg.altBase} — 팩터 DB 미로드 대체)` };
          if (from < real) {
            info.fromIdx = from; info.realIdx = real; info.from = dates[from]; info.to = dates[real];
            synthInfo[k] = info;
          }
        }
        return;
      }
      const model = FACTOR_MODELS[cfg.factorModel];
      if (!model) return;
      const rawObs = [];
      for (let i = real; i < N - 1; i++) {
        if (!(P[i] > 0 && P[i + 1] > 0)) continue;
        const dNext = dates[i + 1];
        const row = FactorData.row(dNext);
        if (!row || row.rf === null || row.rf === undefined || !isFinite(row.rf)) continue;
        const xs = model.x.map(f => f(row));
        if (xs.some(v => !isFinite(v))) continue;
        const r = (P[i + 1] + D[i + 1]) / P[i] - 1;
        rawObs.push({ i, date: dNext, r, rf: row.rf, xs, isZero: Math.abs(r) < 1e-7 });
      }
      // 비유동성 정체구간(Stale Price) 자동 필터링 (예: SPMO 2015-10~2017-10 초기 거래정체일)
      const cleanObs = [];
      for (let t = 0; t < rawObs.length; t++) {
        let z = 0, cnt = 0;
        for (let u = Math.max(0, t - 10); u <= Math.min(rawObs.length - 1, t + 10); u++) {
          cnt++;
          if (rawObs[u].isZero) z++;
        }
        const zRatio = z / Math.max(1, cnt);
        const consecZero = rawObs[t].isZero && ((t > 0 && rawObs[t - 1].isZero) || (t + 1 < rawObs.length && rawObs[t + 1].isZero));
        const postCatchup = t > 0 && rawObs[t - 1].isZero && zRatio > 0.08;
        if (zRatio <= 0.15 && !consecZero && !postCatchup) cleanObs.push(rawObs[t]);
      }
      const useClean = cleanObs.length >= 250;
      const obs = useClean ? cleanObs : rawObs;
      const staleExcluded = useClean ? (rawObs.length - cleanObs.length) : 0;

      let betas = model.defaults.slice(), r2 = null, alphaAnn = null, residuals = null, resDates = null;
      let alphaDaily = -cfg.fee / TD, alphaMode = 'uncalibrated', calibrated = false;
      const n = obs.length;
      if (n >= 250) {
        let alphaHat = null;
        if (model.sumFirstTwo && obs[0].xs.length >= 2) {
          // 제약 회귀: (y - x1) = a + w*(x0 - x1) + sum_{j>=2} b_j*x_j
          const X = obs.map(o => {
            const rx = [1, o.xs[0] - o.xs[1]];
            for (let j = 2; j < o.xs.length; j++) rx.push(o.xs[j]);
            return rx;
          });
          const Yv = obs.map(o => (o.r - o.rf) - o.xs[1]);
          const beta = QROLSMatrixSolver.solve(X, Yv);
          if (beta && Array.from(beta).every(isFinite)) {
            const rawW = beta[1];
            const w = Math.max(0, Math.min(1, rawW));
            betas = [w, 1 - w];
            for (let j = 2; j < beta.length; j++) betas.push(beta[j]);
            if (w !== rawW) {
              let sDiff = 0;
              for (let t = 0; t < n; t++) {
                let pred = 0;
                for (let j = 0; j < betas.length; j++) pred += betas[j] * obs[t].xs[j];
                sDiff += (obs[t].r - obs[t].rf) - pred;
              }
              alphaHat = sDiff / n;
            } else {
              alphaHat = beta[0];
            }
            calibrated = true;
          }
        } else {
          const X = obs.map(o => [1, ...o.xs]);
          const Yv = obs.map(o => o.r - o.rf);
          const beta = QROLSMatrixSolver.solve(X, Yv);
          if (beta && Array.from(beta).every(isFinite)) {
            betas = Array.from(beta).slice(1);
            alphaHat = beta[0];
            calibrated = true;
          }
        }
        if (calibrated && isFinite(alphaHat)) {
          alphaAnn = alphaHat * TD;
          if (alphaHat > 0) {
            alphaDaily = -cfg.fee / TD;
            alphaMode = 'excluded_pos';
          } else {
            alphaDaily = alphaHat;
            alphaMode = 'retained_neg';
          }
          residuals = new Float64Array(n);
          resDates = new Array(n);
          let my = 0;
          for (let t = 0; t < n; t++) my += obs[t].r - obs[t].rf;
          my /= n;
          let sse = 0, sst = 0;
          for (let t = 0; t < n; t++) {
            const y = obs[t].r - obs[t].rf;
            let fit = alphaHat;
            for (let j = 0; j < betas.length; j++) fit += betas[j] * obs[t].xs[j];
            residuals[t] = y - fit;
            resDates[t] = obs[t].date;
            sse += residuals[t] * residuals[t];
            sst += (y - my) * (y - my);
          }
          r2 = sst > 0 ? 1 - sse / sst : 0;
        }
      }
      let ySum = 0;
      for (let i = real + 1; i < N; i++) if (D[i] > 0 && P[i - 1] > 0) ySum += D[i] / P[i - 1];
      const yrs = Math.max(0.5, QuantUtils.daysBetween(dates[real], dates[N - 1]) / 365.25);
      const yieldAnn = Math.min(0.08, ySum / yrs);
      // 역사적 시장 배당수익률 연동 스케일링
      let spSum = 0, spCnt = 0;
      for (let i = real + 1; i < N; i++) {
        const yr = parseInt(dates[i].substring(0, 4), 10);
        spSum += yearTableValue(SP500_DIV_YIELD_BY_YEAR, yr);
        spCnt++;
      }
      const realSpYield = spCnt > 0 ? spSum / spCnt : 0.018;
      const relYield = (yieldAnn > 0 && realSpYield > 0) ? yieldAnn / realSpYield : 1;

      // 시작일 불변 · 월별 제로섬 · RMS 정규화 변동성 연동 잔차 재구성
      const useResiduals = !!(residuals && residuals.length > 0 && model.residualMode !== 'none');
      const resByDate = new Map();
      if (useResiduals) {
        const rn = residuals.length;
        const volAt = model.resVolMode === 'mom_disp'
          ? (d) => FactorData.momDispVolAt(d)
          : (d) => FactorData.mktVolAt(d);
        let vSqSum = 0, vCnt = 0;
        for (let t = 0; t < rn; t++) {
          const mv = volAt(resDates[t]);
          if (mv !== null && isFinite(mv) && mv > 0) { vSqSum += mv * mv; vCnt++; }
        }
        const calibVolRms = vCnt > 0 ? Math.sqrt(vSqSum / vCnt) : 0.01;
        const volFactor = (d) => {
          const mv = volAt(d);
          const ratio = (mv !== null && isFinite(mv) && mv > 0 && calibVolRms > 0) ? (mv / calibVolRms) : 1;
          return Math.max(0.6, Math.min(1.6, ratio));
        };
        const zRes = new Float64Array(rn);
        let resSq = 0, zSq = 0, vfSq = 0;
        for (let t = 0; t < rn; t++) {
          const vf = volFactor(resDates[t]);
          const z = residuals[t] / vf;
          zRes[t] = z;
          resSq += residuals[t] * residuals[t];
          zSq += z * z;
          vfSq += vf * vf;
        }
        const norm = (zSq > 0 && vfSq > 0) ? Math.sqrt((resSq / rn) / ((zSq / rn) * (vfSq / rn))) : 1;
        for (let t = 0; t < rn; t++) zRes[t] *= norm;
        // 크기순으로 정렬해 분위로 뽑는다 — 팩터 자료가 한 달 늘 때마다 표본 번호가 밀려 추정 경로 전체가 새로 뽑히던 문제 방지
        zRes.sort();
        const needYmFrom = dates[minIdx + 1].substring(0, 7);
        const needYmTo = dates[real].substring(0, 7);
        const allF = FactorData.allDates();
        const byYm = new Map();
        for (let fIdx = 0; fIdx < allF.length; fIdx++) {
          const d = allF[fIdx];
          const ym = d.substring(0, 7);
          if (ym < needYmFrom) continue;
          if (ym > needYmTo) break;
          let arr = byYm.get(ym);
          if (!arr) { arr = []; byYm.set(ym, arr); }
          arr.push(d);
        }
        for (const [ym, ymDates] of byYm.entries()) {
          const rng = QuantUtils.mulberry32(QuantUtils.hashString(`factor-res-v5:${k}:${ym}`));
          const lenM = ymDates.length;
          const vals = new Float64Array(lenM);
          let sum = 0;
          for (let p = 0; p < lenM; p++) {
            const idx = Math.floor(rng() * rn);
            const v = zRes[idx] * volFactor(ymDates[p]);
            vals[p] = v;
            sum += v;
          }
          const mean = sum / lenM;
          for (let p = 0; p < lenM; p++) resByDate.set(ymDates[p], vals[p] - mean);
        }
      }

      const fRange = FactorData.dateRange();
      const fMeta = FactorData.meta();
      const modelEnd = !fRange ? '' : (cfg.factorModel === 'TOTAL_MARKET'
        ? (fMeta?.ffLast || fRange[1])
        : ([fMeta?.ffLast, fMeta?.mp6Last].filter(Boolean).sort()[0] || fRange[1]));

      from = this._backfill(P, D, real, minIdx, (i) => {
        const dNext = dates[i + 1];
        if (!fRange || dNext < fRange[0] || dNext > modelEnd) return null;
        const row = FactorData.row(dNext);
        if (!row || row.rf === null || row.rf === undefined || !isFinite(row.rf)) return { r: 0, q: 0 };
        const xs = model.x.map(f => f(row));
        if (xs.some(v => !isFinite(v))) return { r: 0, q: 0 };
        let r = row.rf + alphaDaily + (useResiduals ? (resByDate.get(dNext) || 0) : 0);
        for (let j = 0; j < xs.length; j++) r += betas[j] * xs[j];
        const yr = parseInt(dNext.substring(0, 4), 10);
        const annQ = yieldAnn > 0 ? Math.min(0.08, Math.max(0, relYield * yearTableValue(SP500_DIV_YIELD_BY_YEAR, yr))) : 0;
        return { r: Math.max(-0.95, r), q: ctx.isQuarterEnd(i + 1) ? annQ / 4 : 0 };
      });
      info = {
        method: model.indexReplica ? 'index_tracking' : 'factor', label: model.label, factorNames: model.names, betas, r2,
        alphaMode,
        alphaAnnExcluded: alphaMode === 'excluded_pos' ? alphaAnn : 0,
        alphaAnnRetained: alphaMode === 'retained_neg' ? alphaAnn : 0,
        n, calibrated: calibrated && r2 !== null, yieldAnn,
        residualBootstrap: useResiduals,
        residualMode: useResiduals ? (model.resVolMode === 'mom_disp' ? 'monthly_disp_vol_scaled' : 'monthly_vol_scaled') : 'none',
        staleExcluded,
        constrainedSumOne: !!model.sumFirstTwo,
        histDivScaled: true
      };
    }
    if (info && from < real) {
      info.fromIdx = from; info.realIdx = real;
      info.from = dates[from]; info.to = dates[real];
      synthInfo[k] = info;
    }
  }
}

class DataAvailability {
  /** 화면·최적화 탐색이 함께 쓰는 정적 가용 시작 월 (백필 허용 자산은 백필 하한, 아니면 첫 완전 거래월) */
  static minStartMonth(ticker) {
    const cfg = TICKER_UNIVERSE[ticker];
    if (!cfg) return null;
    return cfg.allowBackfill ? (cfg.backfillMinDate || '1985-01') : cfg.inceptDate;
  }

  static isStaticallyUnavailable(ticker, startMonth) {
    const m = this.minStartMonth(ticker);
    return !m || startMonth < m;
  }

  static check(keys, processed, dates, s) {
    const out = [];
    keys.forEach(k => {
      const fv = processed.firstValid[k];
      if (fv === undefined || fv < 0) { out.push({ ticker: k, reason: '시세 데이터를 불러오지 못했습니다' }); return; }
      if (fv > s && QuantUtils.daysBetween(dates[s], dates[fv]) > GLOBAL_QUANT_CONFIG.AVAIL_TOLERANCE_DAYS) {
        out.push({ ticker: k, reason: `데이터(합성 포함)가 ${dates[fv]}부터 존재`, firstDate: dates[fv] });
      }
    });
    return out;
  }
}

/* ----------------------------------------------------------------------------
 * FIFO 세무 로트 관리자
 * -------------------------------------------------------------------------- */
class FIFOTaxLotManager {
  constructor() { this.lots = []; this.head = 0; }

  buy(shares, costPerShareKrw) {
    if (shares > 0 && isFinite(costPerShareKrw)) this.lots.push({ shares, cost: costPerShareKrw });
  }

  sell(shares, proceedsPerShareKrw) {
    let rem = shares, realized = 0;
    const eps = Math.max(1e-15, shares * 1e-12);
    while (rem > eps && this.head < this.lots.length) {
      const lot = this.lots[this.head];
      const q = Math.min(lot.shares, rem);
      realized += q * (proceedsPerShareKrw - lot.cost);
      lot.shares -= q; rem -= q;
      if (lot.shares <= 1e-15) this.head++;
    }
    if (this.head > 256 && this.head > this.lots.length / 2) { this.lots = this.lots.slice(this.head); this.head = 0; }
    return realized;
  }

  // [보완 3] 손실 로트 매도로 인한 취득단가 왜곡(Negative Basis Step-Up) 방지
  planHarvest(targetGain, proceedsPerShareKrw) {
    let cum = 0, sh = 0;
    for (let k = this.head; k < this.lots.length; k++) {
      const lot = this.lots[k];
      const g = proceedsPerShareKrw - lot.cost;
      if (g <= 0) break; // 앞선 로트가 손실 상태면 비과세 절세 매도-재매수 중단
      const lotGain = lot.shares * g;
      if (cum + lotGain >= targetGain) {
        sh += (targetGain - cum) / g;
        cum = targetGain;
        break;
      }
      cum += lotGain; sh += lot.shares;
    }
    return { shares: sh, gain: cum };
  }

  unrealized(proceedsPerShareKrw) {
    let u = 0;
    for (let k = this.head; k < this.lots.length; k++) u += this.lots[k].shares * (proceedsPerShareKrw - this.lots[k].cost);
    return u;
  }
}

/* ----------------------------------------------------------------------------
 * XIRR 연산기
 * -------------------------------------------------------------------------- */
class XIRRSolver {
  static compute(flows, flowDates, finalVal, finalDate) {
    const cf = [], dd = [];
    flows.forEach((v, i) => { if (v > 0) { cf.push(v); dd.push(flowDates[i]); } });
    if (cf.length === 0 || !(finalVal > GLOBAL_QUANT_CONFIG.EPS)) return cf.length ? -100 : 0;
    const t0 = QuantUtils.parseDateUTC(dd[0]);
    const tk = dd.map(d => (QuantUtils.parseDateUTC(d) - t0) / 86400000 / 365.25);
    const T = (QuantUtils.parseDateUTC(finalDate) - t0) / 86400000 / 365.25;
    if (T <= 0) return 0;
    const dt = tk.map(t => T - t);
    let sameDayCash = 0;
    for (let k = 0; k < cf.length; k++) if (dt[k] <= 0) sameDayCash += cf[k];
    if (sameDayCash >= finalVal) return -100;

    // u = ln(1 + r) 치환: h(u) = sum(cf[k] * exp(u * (T - t_k))) - finalVal 은 전 구간 단조·볼록
    const h = (u) => {
      let v = -finalVal;
      for (let k = 0; k < cf.length; k++) {
        const e = u * dt[k];
        if (e > 500) return Infinity;
        v += cf[k] * (e < -500 ? 0 : Math.exp(e));
      }
      return v;
    };
    const dh = (u) => {
      let v = 0;
      for (let k = 0; k < cf.length; k++) {
        if (dt[k] <= 0) continue;
        const e = u * dt[k];
        if (e > 500) return Infinity;
        v += dt[k] * cf[k] * (e < -500 ? 0 : Math.exp(e));
      }
      return v;
    };
    let u = 0.08;
    for (let it = 0; it < 40; it++) {
      const y = h(u), dy = dh(u);
      if (!isFinite(y) || !isFinite(dy) || dy < 1e-12) break;
      const nu = Math.max(-25, Math.min(25, u - y / dy));
      if (Math.abs(nu - u) < 1e-9 && Math.abs(y) < 1e-3 * finalVal) {
        return Math.max(-100, Math.min(1e6, (Math.exp(nu) - 1) * 100));
      }
      u = nu;
    }
    let lo = -25, hi = 25, flo = h(lo), fhi = h(hi);
    while (fhi < 0 && hi < 200) { hi *= 2; fhi = h(hi); }
    if (flo > 0) return -100;
    if (fhi < 0) return 1e6;
    for (let it = 0; it < 120; it++) {
      const mid = (lo + hi) / 2, fm = h(mid);
      if (Math.abs(fm) < 1e-6 * finalVal || hi - lo < 1e-10) { u = mid; break; }
      if (fm < 0) lo = mid; else hi = mid;
      u = mid;
    }
    return Math.max(-100, Math.min(1e6, (Math.exp(u) - 1) * 100));
  }
}

/* ----------------------------------------------------------------------------
 * 포트폴리오 시뮬레이터
 * -------------------------------------------------------------------------- */
class PortfolioSimulator {
  static shouldRebalance(freq, dateStr) {
    const m = QuantUtils.monthOf(dateStr);
    switch (freq) {
      case 'monthly': return true;
      case 'quarterly': return m === 1 || m === 4 || m === 7 || m === 10;
      case 'semiannual': return m === 1 || m === 7;
      case 'yearly': return m === 1;
      default: return false;
    }
  }

  static monthlyDeposit(ic, monthCounter, drawdown) {
    if (ic.mode === 'lumpSum') return monthCounter === 1 ? ic.lumpSumKrw : 0;
    if (ic.mode === 'dynamicDCA') {
      if (drawdown <= -ic.smartDrop2) return ic.monthlyKrw * ic.smartMult2;
      if (drawdown <= -ic.smartDrop1) return ic.monthlyKrw * ic.smartMult1;
      return ic.monthlyKrw;
    }
    return ic.monthlyKrw;
  }

  static run(spec, ctx, config, s = ctx.s, e = ctx.e) {
    const C = GLOBAL_QUANT_CONFIG;
    const keys = Object.keys(spec.allocations).filter(k => spec.allocations[k] > 0 && ctx.prices[k]);
    const n = keys.length;
    let wSum = 0;
    keys.forEach(k => { wSum += spec.allocations[k]; });
    const W = keys.map(k => spec.allocations[k] / wSum);
    const P = keys.map(k => ctx.prices[k]);
    const Dv = keys.map(k => ctx.divs[k]);
    const isUS = keys.map(k => !QuantUtils.isDomestic(k));
    const isKrSt = keys.map(k => QuantUtils.isKrStock(k));
    const divTax = keys.map(k => config.taxEnabled ? (QuantUtils.isDomestic(k) ? C.KR_DIV_TAX : C.US_DIV_WITHHOLDING) : 0);
    const fee = config.brokerFee, spread = config.fxSpread;
    const krFee = fee > 0 ? Math.min(fee, C.KR_BROKER_FEE_CAP) : 0;
    const feeA = (a) => (isUS[a] ? fee : krFee);
    const shares = new Float64Array(n);
    const seenActive = new Uint8Array(n);
    const lots = keys.map(() => new FIFOTaxLotManager());
    // 초고가 역산 자산(예: SQQQ 1985) 수량 언더플로 차단을 위한 기준가(100) 스케일 정규화
    const pScale = new Float64Array(n);
    for (let a = 0; a < n; a++) {
      let p0 = 0;
      for (let i = s; i <= e; i++) if (P[a][i] > 0) { p0 = P[a][i]; break; }
      pScale[a] = p0 > 0 ? 100 / p0 : 1;
    }
    const pAt = (a, i) => P[a][i] * pScale[a];
    const dAt = (a, i) => Dv[a][i] * pScale[a];

    const len = e - s + 1;
    const values = new Float64Array(len), invested = new Float64Array(len), twr = new Float64Array(len), twrClean = new Float64Array(len);
    const flows = [], flowDates = [];
    let cashKRW = 0, cashUSD = 0, investedKrw = 0, postPrev = 0, postPrevClean = 0, peakTwr = 1, monthCounter = 0;
    let yearRealized = 0, taxesPaid = 0, feesPaid = 0, divNetKrw = 0, divTaxKrw = 0, sellTaxKrw = 0;
    let curYearGrossDivKrw = 0, maxAnnualDivKrw = 0, usDivNetKrw = 0, usRebalRealizedPosKrw = 0, usValSum = 0;
    let fxi = 1;
    const finalYear = ctx.dates[e].substring(0, 4);

    const fxA = (a) => (isUS[a] ? fxi : 1);
    const valueNow = (i) => {
      let v = cashKRW + cashUSD * fxi;
      for (let a = 0; a < n; a++) if (shares[a] > 0) v += shares[a] * pAt(a, i) * fxA(a);
      return v;
    };

    const executeBuys = (i, needN) => {
      let costUSD = 0, costKRW = 0;
      for (let a = 0; a < n; a++) if (needN[a] > 0) { if (isUS[a]) costUSD += needN[a] * (1 + fee); else costKRW += needN[a] * (1 + krFee); }
      if (costUSD > cashUSD + 1e-9) {
        const availKRW = Math.max(0, cashKRW - costKRW);
        const conv = Math.min(costUSD - cashUSD, availKRW / (fxi * (1 + spread)));
        if (conv > 0) { cashKRW -= conv * fxi * (1 + spread); cashUSD += conv; feesPaid += conv * fxi * spread; }
      } else if (costKRW > cashKRW + 1e-9) {
        const availUSD = Math.max(0, cashUSD - costUSD);
        const convKrw = Math.min(costKRW - cashKRW, availUSD * fxi * (1 - spread));
        if (convKrw > 0) { cashUSD -= convKrw / (fxi * (1 - spread)); cashKRW += convKrw; feesPaid += convKrw / (1 - spread) * spread; }
      }
      const sU = costUSD > 0 ? Math.min(1, cashUSD / costUSD) : 0;
      const sK = costKRW > 0 ? Math.min(1, cashKRW / costKRW) : 0;
      for (let a = 0; a < n; a++) {
        if (!(needN[a] > 0)) continue;
        const p = pAt(a, i);
        const fa = feeA(a);
        const amt = needN[a] * (isUS[a] ? sU : sK);
        if (!(amt > 0) || !(p > 0)) continue;
        const sh = amt / p;
        shares[a] += sh;
        lots[a].buy(sh, p * (1 + fa) * fxA(a));
        feesPaid += amt * fa * fxA(a);
        if (isUS[a]) cashUSD -= amt * (1 + fa); else cashKRW -= amt * (1 + fa);
      }
      if (cashUSD < 0 && cashUSD > -1e-6) cashUSD = 0;
      if (cashKRW < 0 && cashKRW > -1e-3) cashKRW = 0;
    };

    const sellShares = (a, i, sh) => {
      if (!(sh > 0)) return 0;
      const p = pAt(a, i);
      if (!(p > 0)) return 0;
      const fa = feeA(a);
      const gross = sh * p;
      const krSellTax = config.taxEnabled && isKrSt[a] ? gross * QuantUtils.krSellTaxRate(ctx.dates[i]) : 0;
      const proceeds = gross * (1 - fa) - krSellTax;
      // 증권거래세는 세금 → taxesPaid, 매매수수료만 feesPaid (합계는 동일)
      feesPaid += gross * fa * fxA(a);
      taxesPaid += krSellTax * fxA(a);
      sellTaxKrw += krSellTax * fxA(a);
      shares[a] -= sh;
      const cleared = shares[a] <= 0 || shares[a] * p * fxA(a) < 1e-6;
      if (cleared) shares[a] = 0;
      const realized = lots[a].sell(sh, (proceeds / sh) * fxA(a));
      if (cleared) { lots[a].lots.length = 0; lots[a].head = 0; }
      if (isUS[a]) { cashUSD += proceeds; return realized; }
      cashKRW += proceeds;
      return 0;
    };

    const trade = (i, mode) => {
      const act = [];
      let wAct = 0;
      for (let a = 0; a < n; a++) if (pAt(a, i) > 0) { act.push(a); wAct += W[a]; seenActive[a] = 1; }
      if (act.length === 0 || wAct <= 0) return;
      const total = valueNow(i);
      const cashTotal = cashKRW + cashUSD * fxi;
      const needN = new Float64Array(n);
      const allActive = act.length === n;
      const denomW = allActive ? wAct : 1;
      if (mode === 'rebalance') {
        for (const a of act) {
          const p = pAt(a, i);
          const fa = feeA(a);
          const tgtN = (allActive ? total * (W[a] / denomW) : total * (W[a] / denomW) / (1 + fa)) / fxA(a);
          const curN = shares[a] * p;
          const diff = tgtN - curN;
          if (diff < -total * 0.0005 / fxA(a)) {
            const realized = sellShares(a, i, -diff / p);
            yearRealized += realized;
            if (isUS[a] && realized > 0) usRebalRealizedPosKrw += realized;
          }
          else if (diff > 0) needN[a] = diff;
        }
      } else {
        for (const a of act) needN[a] = cashTotal * (W[a] / denomW) / fxA(a) / (1 + feeA(a));
      }
      executeBuys(i, needN);
    };

    const runTaxHarvest = (i) => {
      if (config.taxHarvest === false) return;
      for (let a = 0; a < n; a++) {
        if (!isUS[a] || shares[a] <= 0) continue;
        const remaining = C.TAX_ALLOWANCE_KRW - yearRealized;
        if (remaining <= 1000) break;
        const p = pAt(a, i);
        if (!(p > 0)) continue;
        const proceedsPerShareKrw = p * (1 - fee) * fxi;
        const plan = lots[a].planHarvest(remaining, proceedsPerShareKrw);
        const sh = Math.min(plan.shares, shares[a]);
        if (!(sh > 0) || plan.gain <= 0) continue;
        const sellFee = sh * p * fee;
        const buyFee = (sh * p * (1 - fee) / (1 + fee)) * fee;
        const cost = (sellFee + buyFee) * fxi;
        if (plan.gain * C.TAX_RATE <= cost * 1.5) continue; // 수수료 복리 기회비용 1.5배 허들
        yearRealized += lots[a].sell(sh, proceedsPerShareKrw);
        const proceedsUSD = sh * p * (1 - fee);
        const newSh = proceedsUSD / (p * (1 + fee));
        shares[a] += newSh - sh;
        lots[a].buy(newSh, p * (1 + fee) * fxi);
        feesPaid += cost;
      }
    };

    const settleYearEndTax = (i) => {
      let nextYearRealized = 0;
      if (yearRealized > C.TAX_ALLOWANCE_KRW) {
        const taxDue = (yearRealized - C.TAX_ALLOWANCE_KRW) * C.TAX_RATE;
        let tax = taxDue;
        const fromKrw = Math.min(cashKRW, tax);
        cashKRW -= fromKrw; tax -= fromKrw;
        if (tax > 0 && cashUSD > 0) {
          const usd = Math.min(cashUSD, tax / (fxi * (1 - spread)));
          cashUSD -= usd; tax -= usd * fxi * (1 - spread); feesPaid += usd * fxi * spread;
        }
        if (tax > 1e-6) {
          let invVal = 0;
          for (let a = 0; a < n; a++) invVal += shares[a] * pAt(a, i) * fxA(a);
          if (invVal > 0) {
            const maxFric = Math.min(0.2, Math.max(fee, krFee) + spread + QuantUtils.krSellTaxRate(ctx.dates[i]));
            const frac = Math.min(1, (tax / (1 - maxFric)) * 1.005 / invVal);
            for (let a = 0; a < n; a++) {
              if (shares[a] <= 0) continue;
              // 세금 재원용 강제 매도 실현손익은 익년 과세연도로 이월(누락 방지)
              nextYearRealized += sellShares(a, i, shares[a] * frac);
            }
            const fromK = Math.min(cashKRW, tax); cashKRW -= fromK; tax -= fromK;
            if (tax > 0 && cashUSD > 0) {
              const usd = Math.min(cashUSD, tax / (fxi * (1 - spread)));
              cashUSD -= usd; tax -= usd * fxi * (1 - spread); feesPaid += usd * fxi * spread;
            }
          }
        }
        taxesPaid += Math.max(0, taxDue - Math.max(0, tax));
      }
      yearRealized = nextYearRealized;
    };

    for (let i = s; i <= e; i++) {
      const t = i - s;
      fxi = ctx.fx[i];
      for (let a = 0; a < n; a++) {
        const D = dAt(a, i);
        const p = pAt(a, i);
        if (D > 0 && shares[a] > 0 && p > 0) {
          const gross = shares[a] * D;
          const tax = gross * divTax[a];
          const net = gross - tax;
          divTaxKrw += tax * fxA(a);
          divNetKrw += net * fxA(a);
          curYearGrossDivKrw += gross * fxA(a);
          if (isUS[a]) usDivNetKrw += net * fxA(a);
          const fa = feeA(a);
          const sh = net / (p * (1 + fa));
          shares[a] += sh;
          lots[a].buy(sh, p * (1 + fa) * fxA(a));
          feesPaid += sh * p * fa * fxA(a);
        }
      }
      const pre = valueNow(i);
      twr[t] = t === 0 ? 1 : (postPrev > 0 ? twr[t - 1] * (pre / postPrev) : twr[t - 1]);
      twrClean[t] = t === 0 ? 1 : (postPrevClean > 0 ? twrClean[t - 1] * (pre / postPrevClean) : twrClean[t - 1]);
      let dep = 0;
      let newlyActive = false;
      for (let a = 0; a < n; a++) if (!seenActive[a] && pAt(a, i) > 0) { newlyActive = true; break; }
      if (t > 0 && newlyActive && cashKRW + cashUSD * fxi > 1) {
        const fresh = [];
        let wFresh = 0;
        for (let a = 0; a < n; a++) {
          if (!seenActive[a] && pAt(a, i) > 0) { fresh.push(a); wFresh += W[a]; seenActive[a] = 1; }
        }
        if (fresh.length > 0 && wFresh > 0) {
          let wUnseen = 0;
          for (let a = 0; a < n; a++) if (!seenActive[a]) wUnseen += W[a];
          const denomW = wFresh + wUnseen;
          const cashTotal = cashKRW + cashUSD * fxi;
          const needN = new Float64Array(n);
          for (const a of fresh) needN[a] = cashTotal * (W[a] / denomW) / fxA(a) / (1 + feeA(a));
          executeBuys(i, needN);
        }
      }
      if (t === 0 || ctx.isNewMonth[i]) {
        monthCounter++;
        const dd = peakTwr > 0 ? twr[t] / peakTwr - 1 : 0;
        dep = this.monthlyDeposit(config.investConfig, monthCounter, dd);
        investedKrw += dep;
        flows.push(dep); flowDates.push(ctx.dates[i]);
        cashKRW += dep;
        const reb = monthCounter === 1 || this.shouldRebalance(spec.rebalanceFreq, ctx.dates[i]);
        if (reb) trade(i, 'rebalance');
        else if (cashKRW + cashUSD * fxi > 1) trade(i, 'invest');
      }
      const preTaxPost = valueNow(i);
      const basis = pre + dep;
      if (basis > 0) twrClean[t] *= preTaxPost / basis;
      const doHarvest = ctx.isTaxHarvestDay ? !!ctx.isTaxHarvestDay[i] : !!ctx.isYearEnd[i];
      // 최종 청산 연도에는 청산 자체가 당해 250만 원 공제를 쓰므로 절세 매도·재매수는 수수료만 낭비 → 청산 연도 이전에만 실행
      if (config.taxEnabled && doHarvest && i < e && ctx.dates[i].substring(0, 4) < finalYear) runTaxHarvest(i);
      if (config.taxEnabled && ctx.isYearEnd[i] && i < e) settleYearEndTax(i);
      const post = valueNow(i);
      values[t] = post;
      invested[t] = investedKrw;
      if (basis > 0) twr[t] *= post / basis;
      if (twr[t] > peakTwr) peakTwr = twr[t];
      postPrev = post;
      postPrevClean = post;
      let usV = 0;
      for (let a = 0; a < n; a++) if (isUS[a] && shares[a] > 0) usV += shares[a] * pAt(a, i) * fxi;
      usValSum += usV;
      if (ctx.isYearEnd[i] || i === e) {
        if (curYearGrossDivKrw > maxAnnualDivKrw) maxAnnualDivKrw = curYearGrossDivKrw;
        curYearGrossDivKrw = 0;
      }
    }

    // 최종 청산 시 당해 연도 누적 실현손익과 미실현손익을 합산하여 연 250만 원 공제 정합성 유지
    const grossFinal = values[len - 1];
    let finalVal = grossFinal, liquidationTax = 0, liquidationCost = 0, liqSellTax = 0, liqTaxableGainKrw = null;
    if (config.taxEnabled) {
      fxi = ctx.fx[e];
      let proceedsKrw = 0, finalYearNetGain = yearRealized;
      for (let a = 0; a < n; a++) {
        if (shares[a] <= 0) continue;
        const fa = feeA(a);
        const notional = shares[a] * pAt(a, e);
        const stx = isKrSt[a] ? notional * QuantUtils.krSellTaxRate(ctx.dates[e]) : 0;
        liqSellTax += stx;
        const net = notional * (1 - fa) - stx;
        if (isUS[a]) {
          finalYearNetGain += lots[a].unrealized((net / shares[a]) * fxi);
          proceedsKrw += net * fxi * (1 - spread);
        } else proceedsKrw += net;
      }
      proceedsKrw += cashKRW + cashUSD * fxi * (1 - spread);
      liqTaxableGainKrw = finalYearNetGain;
      const rawLiqTax = Math.max(0, finalYearNetGain - C.TAX_ALLOWANCE_KRW) * C.TAX_RATE;
      liquidationTax = Math.min(Math.max(0, proceedsKrw), rawLiqTax);
      liquidationCost = Math.max(0, grossFinal - proceedsKrw - liqSellTax);
      finalVal = Math.max(0, proceedsKrw - liquidationTax);
    }

    return {
      values, invested, twr, twrClean, flows, flowDates, investedKrw, grossFinal, finalVal,
      taxesPaid: taxesPaid + liquidationTax + liqSellTax, feesPaid: feesPaid + liquidationCost, divNetKrw, divTaxKrw,
      sellTaxKrw: sellTaxKrw + liqSellTax,
      maxAnnualDivKrw, usDivNetKrw, usRebalRealizedPosKrw, avgUsVal: usValSum / Math.max(1, len),
      // 청산 연도 과세 대상 해외주식 손익(당해 실현 + 미실현, 원화) — 몬테카를로 취득가 보정 목표값
      liqTaxableGainKrw,
      keys, weights: W
    };
  }
}

/* ----------------------------------------------------------------------------
 * 기관급 성과/위험 분석기
 * -------------------------------------------------------------------------- */
class InstitutionalAnalyticsEngine {
  static analyze(port, bench, rf, ppy) {
    const len = Math.min(port.length, bench.length);
    const empty = { sharpe: 0, sortino: 0, treynor: null, omega: 0, omegaExcess: 0, trackingError: 0, informationRatio: 0, cvar95: 0, beta: 1, volAnn: 0 };
    if (len < 5) return empty;
    let meanP = 0, meanM = 0, meanRaw = 0;
    for (let i = 0; i < len; i++) { meanP += port[i] - rf[i]; meanM += bench[i] - rf[i]; meanRaw += port[i]; }
    meanP /= len; meanM /= len; meanRaw /= len;
    let cov = 0, varM = 0, varP = 0, varRaw = 0, down = 0, pos = 0, neg = 0, exPos = 0, exNeg = 0, meanA = 0;
    for (let i = 0; i < len; i++) {
      const ep = port[i] - rf[i], em = bench[i] - rf[i];
      cov += (ep - meanP) * (em - meanM);
      varM += (em - meanM) ** 2;
      varP += (ep - meanP) ** 2;
      varRaw += (port[i] - meanRaw) ** 2;
      if (ep < 0) down += ep * ep;
      if (ep > 0) exPos += ep; else exNeg += -ep;
      if (port[i] > 0) pos += port[i]; else neg += -port[i];
      meanA += port[i] - bench[i];
    }
    meanA /= len;
    let varA = 0;
    for (let i = 0; i < len; i++) varA += (port[i] - bench[i] - meanA) ** 2;
    const dof = Math.max(1, len - 1);
    const beta = varM > 0 ? cov / varM : 1;
    const vol = Math.sqrt(varP / dof * ppy);
    const volRaw = Math.sqrt(varRaw / dof * ppy);
    const dvol = Math.sqrt(down / len * ppy);
    const te = Math.sqrt(varA / dof * ppy) * 100;
    const sorted = Array.from(port.subarray ? port.subarray(0, len) : port.slice(0, len)).sort((a, b) => a - b);
    const cut = Math.max(1, Math.floor(len * 0.05));
    let cv = 0;
    for (let k = 0; k < cut; k++) cv += sorted[k];
    const rawSharpe = vol > 1e-12 ? Math.max(-20, Math.min(20, meanP * ppy / vol)) : 0;
    const rawSortino = dvol > 1e-12 ? Math.max(-10, Math.min(10, meanP * ppy / dvol)) : (meanP > 0 ? 10 : (meanP < 0 ? -10 : 0));
    const rawOmega = neg > 1e-12 ? Math.min(5, pos / neg) : (pos > 0 ? 5 : 1);
    const rawOmegaEx = exNeg > 1e-12 ? Math.min(5, exPos / exNeg) : (exPos > 0 ? 5 : 1);
    return {
      sharpe: rawSharpe,
      sortino: rawSortino,
      treynor: beta > 0.1 ? meanP * ppy * 100 / beta : null,
      omega: rawOmega,
      omegaExcess: rawOmegaEx,
      trackingError: te,
      informationRatio: te > 1e-9 ? (meanP - meanM) * ppy * 100 / Math.max(te, 1.0) : 0,
      cvar95: -(cv / cut) * 100,
      beta, volAnn: volRaw * 100
    };
  }

  static ulcerAndPain(twr, cagrPct, rfAnnPct) {
    const N = twr.length;
    if (!N) return { ulcerIndex: 0, painRatio: 0 };
    let peak = 0, sq = 0, sum = 0;
    for (let i = 0; i < N; i++) {
      if (twr[i] > peak) peak = twr[i];
      const dd = peak > 0 ? (peak - twr[i]) / peak * 100 : 0;
      sq += dd * dd; sum += dd;
    }
    const pain = sum / N;
    return {
      ulcerIndex: Math.sqrt(sq / N),
      painRatio: pain > 1e-9 ? Math.max(-10, Math.min(10, (cagrPct - rfAnnPct) / pain)) : (cagrPct > rfAnnPct ? 10 : (cagrPct < rfAnnPct ? -10 : 0))
    };
  }

  static rollingSharpe(rets, rf, dates, ppy) {
    const w = Math.round(3 * ppy);
    const N = rets.length;
    if (N < w || w < 2) return [];
    const out = [];
    const pushPoint = (i) => {
      let m = 0;
      for (let k = i - w; k < i; k++) m += rets[k] - rf[k];
      m /= w;
      let v = 0;
      for (let k = i - w; k < i; k++) v += (rets[k] - rf[k] - m) ** 2;
      const vol = Math.sqrt(v / Math.max(1, w - 1) * ppy);
      out.push({ date: dates[i - 1], sharpe: vol > 1e-9 ? Math.max(-20, Math.min(20, m * ppy / vol)) : 0 });
    };
    let lastI = w;
    for (let i = w; i <= N; i += 21) { pushPoint(i); lastI = i; }
    if (lastI < N) pushPoint(N);
    return out;
  }
}

/* ----------------------------------------------------------------------------
 * Fama-French 5팩터 + 모멘텀 회귀
 * -------------------------------------------------------------------------- */
class FamaFrenchEngine {
  static solve(usdRets, retDates, proxy) {
    const N = usdRets.length;
    const X = [], Y = [];
    let names, modelLabel, modelType;
    if (FactorData.available()) {
      for (let i = 0; i < N; i++) {
        if (!FactorData.hasFF6(retDates[i])) continue;
        const r = FactorData.row(retDates[i]);
        X.push([1, r.mktRf, r.smb, r.hml, r.rmw, r.cma, r.mom]);
        Y.push(usdRets[i] - r.rf);
      }
      names = ['Alpha', 'MKT-RF', 'SMB', 'HML', 'RMW', 'CMA', 'MOM'];
      modelLabel = 'Fama-French 5팩터 + 모멘텀 (Kenneth R. French 공식 일간)';
      modelType = 'FF5_MOM';
    }
    if (X.length < 60 && proxy) {
      X.length = 0; Y.length = 0;
      for (let i = 0; i < N; i++) {
        const rf = HistoricalInterestRates.rfDaily(retDates[i]);
        const m = proxy.SPY?.[i], s = proxy.IWM?.[i], h = proxy.SCHD?.[i];
        if (![m, s, h].every(v => v !== undefined && isFinite(v))) continue;
        X.push([1, m - rf, s - m, h - m]);
        Y.push(usdRets[i] - rf);
      }
      names = ['Alpha', 'MKT-RF', 'SMB', 'HML'];
      modelLabel = 'ETF 대리 3팩터 (SPY·IWM·SCHD) — 공식 팩터 미보유 구간';
      modelType = 'PROXY';
    }
    if (X.length < 30) return this.empty('관측치 부족');
    return this.ols(X, Y, names, modelLabel, modelType);
  }

  static ols(X, Y, names, modelLabel, modelType) {
    const N = X.length, K = X[0].length;
    const beta = QROLSMatrixSolver.solve(X, Y);
    if (!beta) return this.empty('회귀 실패');
    const e = new Float64Array(N);
    let my = 0; Y.forEach(v => { my += v; }); my /= N;
    let sst = 0, sse = 0;
    for (let i = 0; i < N; i++) {
      let yp = 0;
      for (let j = 0; j < K; j++) yp += beta[j] * X[i][j];
      e[i] = Y[i] - yp;
      sst += (Y[i] - my) ** 2; sse += e[i] ** 2;
    }
    const hac = NeweyWestHACEngine.compute(X, e);
    const TD = GLOBAL_QUANT_CONFIG.TRADING_DAYS;
    const details = {};
    for (let j = 0; j < K; j++) {
      const coeff = j === 0 ? beta[0] * TD * 100 : beta[j];
      const se = hac ? (j === 0 ? hac.se[0] * TD * 100 : hac.se[j]) : NaN;
      const t = se > 0 ? coeff / se : 0;
      const at = Math.abs(t);
      details[names[j]] = { beta: coeff, se, tStat: t, stars: at >= 2.58 ? '***' : at >= 1.96 ? '**' : at >= 1.645 ? '*' : '' };
    }
    const g = (nm) => details[nm]?.beta ?? 0;
    return {
      modelType, modelLabel, nObs: N,
      alpha: g('Alpha'), bMkt: g('MKT-RF'), bSmb: g('SMB'), bHml: g('HML'), bRmw: g('RMW'), bCma: g('CMA'), bMom: g('MOM'),
      rSquared: sst > 0 ? Math.max(0, 1 - sse / sst) : 0,
      factorDetails: details
    };
  }

  static empty(reason) {
    return { modelType: 'NONE', modelLabel: `분석 불가 (${reason})`, nObs: 0, alpha: 0, bMkt: 1, bSmb: 0, bHml: 0, bRmw: 0, bCma: 0, bMom: 0, rSquared: 0, factorDetails: {} };
  }
}

/* ----------------------------------------------------------------------------
 * 몬테카를로 Stationary Bootstrap 엔진
 * -------------------------------------------------------------------------- */
class MonteCarloEngine {
  /**
   * 월말 미국 자산 취득가(원화) 갱신 — run() 과 실제 경로 보정(calibrateBasisStep) 공용
   *  stepFracM > 0: 평가액 대비 비율만큼 취득가 상향(리밸런싱 실현이익 재투자, 미실현이익 상한)
   *  stepFracM < 0: 평가액 대비 비율만큼 취득가 하향(리밸런싱 실현손실·양도세 납부 매도로 빠져나간 취득가)
   */
  static nextUsBasis(usBasis, usVal, divRateM, stepFracM, harvest, fee) {
    usBasis += usVal * divRateM;
    if (stepFracM > 0) { if (usVal > usBasis) usBasis += Math.min(usVal - usBasis, usVal * stepFracM); }
    else if (stepFracM < 0) usBasis = Math.max(0, usBasis + usVal * stepFracM);
    if (harvest) {
      const ug = usVal * (1 - fee) - usBasis;
      if (ug > 0) usBasis += Math.min(ug, GLOBAL_QUANT_CONFIG.TAX_ALLOWANCE_KRW);
    }
    return usBasis;
  }

  /** 주어진 월수익·입금 경로를 run() 과 같은 식으로 한 번 재생 → 최종 평가액·미국 취득가·과세 대상 이익·세후 청산금 */
  static replay(monthlyR, deps, lc, stepFracM = lc?.usRebalStepFracM || 0) {
    const C = GLOBAL_QUANT_CONFIG;
    const M = monthlyR.length;
    const wUS = lc?.wUS || 0, fee = lc?.fee || 0, divM = lc?.usDivRateM || 0;
    const harvestOn = !!(lc && lc.taxEnabled && lc.taxHarvest !== false);
    const mask = (harvestOn && lc.harvestMask && lc.harvestMask.length === M) ? lc.harvestMask : null;
    let v = 0, b = 0;
    for (let m = 0; m < M; m++) {
      const dep = deps[m] || 0;
      if (wUS > 0) b += dep * wUS;
      v = (v + dep) * Math.max(0, 1 + monthlyR[m]);
      if (wUS > 0) b = this.nextUsBasis(b, v * wUS, divM, stepFracM, harvestOn && (mask ? mask[m] === 1 : ((m % 12 === 11) && m < M - 1)), fee);
    }
    const gain = wUS > 0 ? v * wUS * (1 - fee) - b : 0;
    let afterTax = v;
    if (lc && lc.taxEnabled) {
      const krFee = lc.krFee ?? fee, krSellTax = lc.krSellTax ?? C.KR_STOCK_SELL_TAX, wKrSt = lc.wKrSt || 0;
      const liqCostRate = wUS * (1 - (1 - fee) * (1 - (lc.spread || 0))) + wKrSt * (krFee + krSellTax) + Math.max(0, 1 - wUS - wKrSt) * krFee;
      const proceeds = v * (1 - liqCostRate);
      const liqTax = Math.max(0, Math.max(0, gain) - C.TAX_ALLOWANCE_KRW) * C.TAX_RATE;
      afterTax = Math.max(0, proceeds - Math.min(proceeds, liqTax));
    }
    return { v, basis: b, gain, afterTax };
  }

  /**
   * 취득가 변동률(월, 평가액 대비)을 실제 경로에 맞춰 역산
   *  실제 시뮬레이터의 청산 연도 과세 대상 이익(당해 실현 + 미실현)을 목표로, 같은 월수익·입금 경로를
   *  재생했을 때 같은 이익이 나오는 stepFracM 을 이분법으로 찾는다. 리밸런싱 실현손실, 연말 양도세 납부용
   *  강제 매도로 빠져나간 취득가, 비중 드리프트가 함께 반영된다. 해가 범위 밖이면 경계값으로 자른다.
   */
  static calibrateBasisStep(monthlyR, deps, lc, targetGain, lo = -0.05, hi = 0.15) {
    if (!lc || !lc.taxEnabled || !(lc.wUS > 0) || !isFinite(targetGain) || !monthlyR.length) return null;
    const g = (st) => this.replay(monthlyR, deps, lc, st).gain;
    const gLo = g(lo), gHi = g(hi);
    if (targetGain >= gLo) return lo;
    if (targetGain <= gHi) return hi;
    for (let k = 0; k < 48; k++) {
      const mid = 0.5 * (lo + hi);
      if (g(mid) > targetGain) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  static run(poolR, opts = {}) {
    const P = poolR.length;
    const M = opts.totalMonths || P;
    const iterations = opts.iterations || GLOBAL_QUANT_CONFIG.MC_ITERATIONS;
    const empty = {
      active: false, afterTax: false,
      p5: 0, p25: 0, p50: 0, p75: 0, p95: 0, p5Multiple: 0,
      lossProb: 0, actualPercentile: 50, mddP50: 0, mddP95: 0,
      avgInvested: 0, p5Xirr: 0, hasPathwiseP5Xirr: false, blockLen: 1, iterations, fanChart: null
    };
    if (P < 2 || M < 1) return empty;
    const L = P >= 24 ? 6 : (P >= 6 ? 3 : 1);
    const switchProb = 1 / L;
    const rng = QuantUtils.mulberry32((opts.seed || 0) >>> 0);
    const vals = new Float64Array(iterations);
    const mults = new Float64Array(iterations);
    const mdds = new Float64Array(iterations);
    const ic = opts.investConfig;
    const fallbackFlows = opts.fallbackFlows || [];
    const firstFrac = opts.firstMonthFrac ?? 1;
    const lastFrac = opts.lastMonthFrac ?? 1;

    const C = GLOBAL_QUANT_CONFIG;
    const lc = opts.liqConfig || null;
    const taxOn = !!(lc && lc.taxEnabled);
    const wUS = taxOn ? (lc.wUS || 0) : 0;
    const wKrSt = taxOn ? (lc.wKrSt || 0) : 0;
    const fee = taxOn ? (lc.fee || 0) : 0;
    const krFee = taxOn ? (lc.krFee ?? fee) : 0;
    const krSellTax = taxOn ? (lc.krSellTax ?? C.KR_STOCK_SELL_TAX) : 0;
    const spread = taxOn ? (lc.spread || 0) : 0;
    const liqCostRate = taxOn
      ? wUS * (1 - (1 - fee) * (1 - spread)) + wKrSt * (krFee + krSellTax) + Math.max(0, 1 - wUS - wKrSt) * krFee
      : 0;
    const usDivRateM = taxOn ? (lc.usDivRateM || 0) : 0;
    const usRebalStepFracM = taxOn ? (lc.usRebalStepFracM || 0) : 0;
    const harvestOn = taxOn && lc.taxHarvest !== false;
    // 절세 재매수 월: 실제 달력 12월 중 청산 연도 이전(실제 시뮬레이터와 동일 규칙). 달력 정보가 없으면 12개월 주기 근사
    const harvestMask = (harvestOn && lc.harvestMask && lc.harvestMask.length === M) ? lc.harvestMask : null;
    const isHarvestMonth = (m) => harvestMask ? harvestMask[m] === 1 : ((m % 12 === 11) && m < M - 1);

    let cpIdx = null, cpAtMonth = null;
    if (opts.recordPaths && M >= 2) {
      const stride = Math.max(1, Math.ceil(M / 60));
      cpIdx = [];
      cpAtMonth = new Int32Array(M).fill(-1);
      for (let m = 0; m < M; m += stride) { cpAtMonth[m] = cpIdx.length; cpIdx.push(m); }
      if (cpIdx[cpIdx.length - 1] !== M - 1) { cpAtMonth[M - 1] = cpIdx.length; cpIdx.push(M - 1); }
    }
    const cpCols = cpIdx ? Array.from({ length: cpIdx.length }, () => new Float64Array(iterations)) : null;

    const trackDynXirr = !!(ic?.mode === 'dynamicDCA' && opts.flowDates && opts.flowDates.length === M && opts.finalDate);
    const xStride = Math.max(1, Math.floor(iterations / 1000));
    const dynFlows = trackDynXirr ? new Float64Array(M) : null;
    const dynXirrs = trackDynXirr ? [] : null;
    let lossCount = 0, invSum = 0;
    for (let it = 0; it < iterations; it++) {
      let v = 0, inv = 0, usBasis = 0, twr = 1, peak = 1, maxDD = 0;
      let idx = Math.floor(rng() * P);
      const wantXirr = trackDynXirr && (it % xStride === 0);
      for (let m = 0; m < M; m++) {
        if (m > 0) {
          if (L === 1 || rng() < switchProb) idx = Math.floor(rng() * P);
          else idx = (idx + 1) % P;
        }
        const dd = peak > 0 ? twr / peak - 1 : 0;
        const dep = ic ? PortfolioSimulator.monthlyDeposit(ic, m + 1, dd) : (fallbackFlows[m] || 0);
        if (wantXirr) dynFlows[m] = dep;
        inv += dep;
        if (taxOn && wUS > 0) usBasis += dep * wUS;
        let r = poolR[idx];
        if (m === 0 && firstFrac < 0.99) r = Math.pow(Math.max(1e-6, 1 + r), firstFrac) - 1;
        else if (m === M - 1 && lastFrac < 0.99) r = Math.pow(Math.max(1e-6, 1 + r), lastFrac) - 1;
        v = (v + dep) * Math.max(0, 1 + r);
        if (taxOn && wUS > 0) usBasis = MonteCarloEngine.nextUsBasis(usBasis, v * wUS, usDivRateM, usRebalStepFracM, harvestOn && isHarvestMonth(m), fee);
        twr *= Math.max(1e-6, 1 + r);
        if (twr > peak) peak = twr;
        const curDD = peak > 0 ? twr / peak - 1 : 0;
        if (curDD < maxDD) maxDD = curDD;
        if (cpAtMonth && cpAtMonth[m] >= 0) cpCols[cpAtMonth[m]][it] = v;
      }
      let vTerm = v;
      if (taxOn) {
        const proceeds = v * (1 - liqCostRate);
        const usGain = wUS > 0 ? Math.max(0, v * wUS * (1 - fee) - usBasis) : 0;
        const liqTax = wUS > 0 ? Math.max(0, usGain - C.TAX_ALLOWANCE_KRW) * C.TAX_RATE : 0;
        vTerm = Math.max(0, proceeds - Math.min(proceeds, liqTax));
      }
      vals[it] = vTerm;
      mults[it] = inv > 0 ? vTerm / inv : 0;
      mdds[it] = maxDD < 0 ? -maxDD * 100 : 0;
      if (wantXirr) dynXirrs.push(XIRRSolver.compute(dynFlows, opts.flowDates, vTerm, opts.finalDate));
      invSum += inv;
      if (vTerm < inv) lossCount++;
    }
    vals.sort();
    mults.sort();
    mdds.sort();
    if (dynXirrs) dynXirrs.sort((a, b) => a - b);
    const q = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    const actual = opts.actualFinal ?? opts.actualGrossFinal ?? 0;
    let leActual = 0;
    if (actual > 0) {
      if (ic?.mode === 'dynamicDCA' && opts.actualInvested > 0) {
        const actMult = actual / opts.actualInvested;
        for (let it = 0; it < iterations; it++) if (mults[it] <= actMult) leActual++;
      } else {
        for (let it = 0; it < iterations; it++) if (vals[it] <= actual) leActual++;
      }
    }
    let fanChart = null;
    if (cpCols) {
      const lenC = cpIdx.length;
      const p5 = new Array(lenC), p25 = new Array(lenC), p50 = new Array(lenC), p75 = new Array(lenC), p95 = new Array(lenC);
      for (let c = 0; c < lenC; c++) {
        cpCols[c].sort();
        p5[c] = q(cpCols[c], 0.05);
        p25[c] = q(cpCols[c], 0.25);
        p50[c] = q(cpCols[c], 0.50);
        p75[c] = q(cpCols[c], 0.75);
        p95[c] = q(cpCols[c], 0.95);
      }
      fanChart = {
        labels: cpIdx.map(m => opts.monthLabels?.[m] || `M${m + 1}`),
        p5, p25, p50, p75, p95,
        actual: opts.actualSeries ? cpIdx.map(m => opts.actualSeries[m]) : null,
        invested: opts.investedSeries ? cpIdx.map(m => opts.investedSeries[m]) : null,
        afterTaxPoint: false
      };
      // 세후 모드: 경로(청산세 전 평가금) 끝에 '세후 청산' 지점을 덧붙여 점수·CSV 의 세후 P5/P50/P95 와 같은 값이 차트에도 보이게 함
      if (taxOn) {
        fanChart.labels.push('세후 청산');
        fanChart.p5.push(q(vals, 0.05)); fanChart.p25.push(q(vals, 0.25)); fanChart.p50.push(q(vals, 0.50));
        fanChart.p75.push(q(vals, 0.75)); fanChart.p95.push(q(vals, 0.95));
        if (fanChart.actual) fanChart.actual.push(opts.actualFinal ?? fanChart.actual[fanChart.actual.length - 1]);
        if (fanChart.invested) fanChart.invested.push(fanChart.invested[fanChart.invested.length - 1]);
        fanChart.afterTaxPoint = true;
      }
    }
    return {
      active: true,
      afterTax: taxOn,
      p5: q(vals, 0.05), p25: q(vals, 0.25), p50: q(vals, 0.50), p75: q(vals, 0.75), p95: q(vals, 0.95),
      p5Multiple: q(mults, 0.05),
      lossProb: (lossCount / iterations) * 100,
      actualPercentile: actual > 0 ? (leActual / iterations) * 100 : 50,
      mddP50: q(mdds, 0.50),
      mddP95: q(mdds, 0.95),
      avgInvested: invSum / iterations,
      p5Xirr: dynXirrs && dynXirrs.length ? q(dynXirrs, 0.05) : 0,
      hasPathwiseP5Xirr: !!(dynXirrs && dynXirrs.length),
      blockLen: L,
      iterations,
      fanChart
    };
  }
}

/* ----------------------------------------------------------------------------
 * 5축 퀀트 점수 산출기
 * -------------------------------------------------------------------------- */
class QuantScoreEngine {
  static WEIGHTS = { w1: 0.25, w2: 0.25, w3: 0.20, w4: 0.15, w5: 0.15 };

  /**
   * 하위점수: 다섯 축은 실제로 두 가지를 잰다 (여덟 기간의 종목 간 순위상관 ②–⑤ 0.64~0.97, ③–④ 0.69~0.86, 두 묶음 사이 0.06~0.55).
   * 성격도 달라서 '위험 방어' 순위는 다음 5년에도 대체로 유지되지만(상관 평균 0.79) '수익·효율' 순위는 약하게만 유지된다(0.31)
   * → 총점과 함께 따로 보여 준다. 총점(표본 보정 전) = 0.65 × 수익·효율 + 0.35 × 위험 방어.
   */
  static GROUPS = { earn: { label: '수익·효율', axes: ['return', 'efficiency', 'path'] }, guard: { label: '위험 방어', axes: ['pain', 'tail'] } };

  static subScores(axes) {
    const out = {};
    for (const [g, { axes: keys }] of Object.entries(this.GROUPS)) {
      let w = 0, v = 0;
      axes.forEach(a => { if (a.on && keys.includes(a.key)) { w += a.weight; v += a.weight * a.ratio; } });
      out[g] = w > 0 ? Math.round(v / w * 1000) / 10 : null;
    }
    return out;
  }

  static calculatePeriodMonths(startMonth, endMonth) {
    const [sY, sM] = startMonth.split('-').map(Number);
    const [eY, eM] = endMonth.split('-').map(Number);
    return (eY - sY) * 12 + (eM - sM) + 1;
  }

  static painFactor(ulcer, mdd) {
    // 기준선(Ulcer 5%, MDD 20%) 이하를 감점하지 않도록 비음수 클램핑하여 전 구간 단조성 보장
    const zU = Math.max(0, (ulcer - 5.0) / 5.5), zM = Math.max(0, (mdd - 20.0) / 18.0);
    const c = 0.70710678;
    const pc1 = c * zU + c * zM, pc2 = c * zU - c * zM;
    return Math.min(1, Math.max(0, Math.exp(-0.35 * Math.max(0, pc1) - 0.25 * Math.max(0, pc2))));
  }

  static calculate(res, periodMonths, rfAnnPct) {
    const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
    const xirr = num(res.annualizedXIRR), sortino = Math.max(0, num(res.sortino)), omega = Math.max(0, num(res.omegaExcess ?? res.omega));
    const pain = Math.max(0, num(res.painRatio)), ulcer = Math.max(0, num(res.ulcerIndex)), cvar = Math.max(0, num(res.cvar95));
    const mdd = Math.max(0, Math.abs(num(res.twrMdd))), ir = num(res.informationRatio), alpha = num(res.ff?.alpha);
    const vol = Math.max(10, num(res.volAnn, 16));
    const W = this.WEIGHTS;

    // XIRR(자금가중)과 같은 현금흐름 기준의 무위험 XIRR 을 우선 사용, 없으면 시간평균 rf 로 대체
    const rfBase = (typeof res.rfXirr === 'number' && isFinite(res.rfXirr)) ? res.rfXirr : rfAnnPct;
    const excess = xirr - rfBase;
    const adjExcess = excess / Math.pow(vol / 16, 0.35);
    const a1r = Math.max(0, Math.min(22, 22 * (1 - Math.exp(-0.14 * Math.max(0, adjExcess)))));
    const alphaT = num(res.ff?.factorDetails?.Alpha?.tStat, 0);
    const sigW = Math.min(1, Math.max(0, Math.abs(alphaT) / 1.96));
    const a1Alpha = alpha > 0 ? 3 * sigW * (1 - Math.exp(-0.25 * alpha)) : 0;
    // 정보비율은 꼬리 위험이 아니라 'SPY 대비 꾸준한 초과성과'이므로 ①축에 둔다. ④에 있을 때는 CVaR 과 반대로 움직여
    // (순위상관 약 −0.5) 축 안에서 상쇄됐다. ④의 실제 영향(총점 분산 비중)은 옮긴 뒤에도 3~11% 로 명목 15% 보다 작다(종목 간 CVaR 차이가 작기 때문).
    const irSig = 1 / (1 + Math.exp(-0.75 * ir));
    const a1 = 0.8 * Math.min(25, a1r + a1Alpha) + 0.2 * 25 * irSig;

    const a2 = 25 * (0.5 * (1 - Math.exp(-0.65 * sortino)) + 0.3 * (1 - Math.exp(-9.0 * Math.max(0, omega - 1))) + 0.2 * (1 - Math.exp(-0.5 * pain)));
    const a3 = 20 * this.painFactor(ulcer, mdd);
    const a4 = 15 * Math.exp(-Math.max(0, cvar - 1) / 4.5); // 일간 CVaR 1% 이하(단기채 수준)는 만점
    const mc = res.monteCarlo;
    const mcOn = !!(mc && mc.p50 > 0);
    const survive = mcOn ? Math.max(0, Math.min(1, 1 - num(mc.lossProb, 0) / 100)) : 0;
    const p5Sig = mcOn ? 1 / (1 + Math.exp(-0.18 * (num(mc.p5Xirr, 0) - 2))) : 0;
    const a5 = mcOn ? 15 * (0.5 * survive + 0.5 * p5Sig) : 0;

    const axes = [
      { key: 'return', label: '① 수익성 (초과수익·알파·정보비율)', raw: a1, max: 25, weight: W.w1, on: true },
      { key: 'efficiency', label: '② 하방 효율 (소티노·오메가·페인)', raw: a2, max: 25, weight: W.w2, on: true },
      { key: 'pain', label: '③ 고통 방어 (Ulcer·MDD)', raw: a3, max: 20, weight: W.w3, on: true },
      { key: 'tail', label: '④ 꼬리 위험 (CVaR)', raw: a4, max: 15, weight: W.w4, on: true },
      { key: 'path', label: '⑤ 경로 안정성 (MC 손실확률·P5 XIRR)', raw: a5, max: 15, weight: W.w5, on: mcOn }
    ];
    const totalW = axes.filter(a => a.on).reduce((s, a) => s + a.weight, 0);
    const fSample = 1 - Math.exp(-Math.max(1, periodMonths) / 22);
    let total = 0, rawTotal = 0;
    axes.forEach(a => {
      a.ratio = a.max > 0 ? a.raw / a.max : 0;
      const basePts = a.on ? (a.ratio * a.weight / totalW) * 100 : 0;
      rawTotal += basePts;
      a.contribution = basePts * fSample;
      total += a.contribution;
    });
    return {
      total: Math.round(Math.max(0, Math.min(100, total)) * 10) / 10,
      rawTotal: Math.round(Math.max(0, Math.min(100, rawTotal)) * 10) / 10,
      axes, fSample, rfBase, excess,
      sub: this.subScores(axes)
    };
  }

  /** SPY 와의 점수 차이가 95% 표본 오차(band)를 넘는지: 'above' | 'below' | 'tie' | null(오차 미계산) */
  static gapVerdict(diff, band) {
    if (!(band > 0) || !isFinite(diff)) return null;
    return Math.abs(diff) <= band ? 'tie' : diff > 0 ? 'above' : 'below';
  }

  /**
   * 여러 전략을 한꺼번에 SPY 와 비교한 판정. 전략마다 95% 로 따로 판정하면 실제 차이가 없어도 하나 이상이 '높음/낮음'으로 나올 확률이
   * 4개 비교에서 약 14%, 9개 비교에서 약 30% 다(실제 상관 구조 기준) → 시장 상태 등급 검정과 같은 Holm 보정을 함께 적용한다.
   *  rows: [{ key, diff, band }] (band = 1.96 × 표준오차). 반환 { key: { verdict, weak, pAdj, family } }
   *  weak = 개별 95% 오차는 넘지만 보정하면 우연일 수 있는 차이
   */
  static gapVerdicts(rows) {
    const use = rows.filter(r => r.band > 0 && isFinite(r.diff));
    const adj = QuantUtils.holmAdjust(use.map(r => 2 * (1 - QuantUtils.normalCDF(1.96 * Math.abs(r.diff) / r.band))));
    const out = {};
    use.forEach((r, i) => { const verdict = this.gapVerdict(r.diff, r.band); out[r.key] = { verdict, weak: verdict !== 'tie' && adj[i] >= 0.05, pAdj: adj[i], family: use.length }; });
    return out;
  }

  /**
   * 같은 기간·같은 입금 조건의 기준 전략(SPY)과 비교. 종합점수의 절대 수준은 검증 기간에 크게 좌우되므로
   * (같은 SPY 도 2000~2010년 약 21점, 2016~2026년 약 71점) 우열은 기준선과의 차이로 읽는다.
   * 축마다 실제로 도달하는 범위도 달라 축끼리의 강약은 절대 비율이 아니라
   * 기준선 대비 기여 점수 차이(pts, 합계 = 총점 차이)로 판정한다. gap 은 원점수 비율 차이(%p).
   */
  static compare(res, base) {
    if (!res?.scoreBreakdown || !base?.scoreBreakdown) return null;
    const axes = res.scoreBreakdown.axes.map((a, i) => {
      const b = base.scoreBreakdown.axes[i];
      const on = !!(a.on && b.on);
      return { key: a.key, label: a.label, on, baseRatio: b.ratio, gap: on ? (a.ratio - b.ratio) * 100 : 0, pts: a.contribution - b.contribution };
    });
    const sorted = axes.filter(x => x.on).sort((x, y) => y.pts - x.pts);
    return { diff: Math.round((res.score - base.score) * 10) / 10, baseScore: base.score, axes, best: sorted[0] || null, worst: sorted[sorted.length - 1] || null };
  }
}

/* ----------------------------------------------------------------------------
 * 백테스트 실행기
 * -------------------------------------------------------------------------- */
class BacktestRunner {
  static buildContext(dates, processed, fxData, s, e) {
    const N = dates.length;
    const fx = new Float64Array(N);
    const fxEntries = fxData ? Array.from(fxData.priceMap.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)) : [];
    const firstFxDate = fxEntries.length ? fxEntries[0][0] : null;
    let j = 0, last = 0;
    for (let i = 0; i < N; i++) {
      while (j < fxEntries.length && fxEntries[j][0] <= dates[i]) { last = fxEntries[j][1]; j++; }
      fx[i] = last > 0 ? last : FxHistory.fallback(dates[i]);
    }
    const rf = new Float64Array(N);
    for (let i = 0; i < N; i++) rf[i] = HistoricalInterestRates.krwRfDaily(dates[i]);
    const isNewMonth = new Uint8Array(N), isYearEnd = new Uint8Array(N), isTaxHarvestDay = new Uint8Array(N);
    let yStart = 0;
    for (let i = 0; i < N; i++) {
      isNewMonth[i] = (i === 0 || dates[i].substring(0, 7) !== dates[i - 1].substring(0, 7)) ? 1 : 0;
      const ye = (i === N - 1 || dates[i].substring(0, 4) !== dates[i + 1].substring(0, 4));
      isYearEnd[i] = ye ? 1 : 0;
      if (ye) {
        const yr = parseInt(dates[i].substring(0, 4), 10);
        // 결제일 기준 양도소득 귀속: 미국 T+1(2024년~) → 연말 1거래일 전, T+2/T+3(이전) → 2거래일 전
        const lead = yr >= 2024 ? 1 : 2;
        isTaxHarvestDay[Math.max(yStart, i - lead)] = 1;
        yStart = i + 1;
      }
    }
    const years = Math.max(1 / 12, QuantUtils.daysBetween(dates[s], dates[e]) / 365.25);
    const ppy = Math.max(200, Math.min(300, (e - s) / years));
    const fxApprox = !FxHistory.available() && (!firstFxDate || dates[s] < firstFxDate);
    const fxH10 = FxHistory.available() && dates[s] <= FxHistory.lastDate();
    const fxMissing = !fxData || fxEntries.length === 0;
    return { dates, prices: processed.prices, divs: processed.divs, synthInfo: processed.synthInfo, fx, rf, rfCurrency: 'KRW', isNewMonth, isYearEnd, isTaxHarvestDay, s, e, ppy, fxApprox, fxH10, fxMissing, firstFxDate };
  }

  static usdTR(ctx, key, s, e) {
    const P = ctx.prices[key], D = ctx.divs[key];
    if (!P) return null;
    const out = new Float64Array(e - s);
    for (let i = s; i < e; i++) out[i - s] = (P[i] > 0 && P[i + 1] > 0) ? (P[i + 1] + D[i + 1]) / P[i] - 1 : NaN;
    return out;
  }

  static benchmarkKRW(ctx, s, e) {
    const r = this.usdTR(ctx, 'SPY', s, e);
    if (!r) return new Float64Array(e - s);
    for (let i = s; i < e; i++) {
      const v = r[i - s];
      r[i - s] = isFinite(v) ? (1 + v) * ctx.fx[i + 1] / ctx.fx[i] - 1 : 0;
    }
    return r;
  }

  /** 동일 현금흐름(입금일·금액)을 원화 무위험금리로 일복리 운용했을 때의 XIRR(%) */
  static riskFreeXirr(sim, ctx, s, e) {
    if (!sim.flows || !sim.flows.length) return null;
    const dep = new Map();
    sim.flowDates.forEach((d, k) => dep.set(d, (dep.get(d) || 0) + (sim.flows[k] || 0)));
    let v = 0;
    for (let i = s; i <= e; i++) {
      if (i > s) v *= 1 + ctx.rf[i];
      v += dep.get(ctx.dates[i]) || 0;
    }
    const x = XIRRSolver.compute(sim.flows, sim.flowDates, v, ctx.dates[e]);
    return isFinite(x) ? x : null;
  }

  static analyzeSim(spec, sim, ctx, s, e, periodMonths, extra = {}) {
    const len = e - s + 1;
    const twr = sim.twr;
    const twrRisk = sim.twrClean || sim.twr;
    const rets = new Float64Array(len - 1);
    const usd = new Float64Array(len - 1);
    for (let t = 1; t < len; t++) {
      const r = twrRisk[t - 1] > 0 ? twrRisk[t] / twrRisk[t - 1] - 1 : 0;
      rets[t - 1] = r;
      usd[t - 1] = (1 + r) * ctx.fx[s + t - 1] / ctx.fx[s + t] - 1;
    }
    const rfSlice = ctx.rf.subarray(s + 1, e + 1);
    const retDates = ctx.dates.slice(s + 1, e + 1);
    const bench = extra.bench || this.benchmarkKRW(ctx, s, e);
    const ppy = extra.ppy || ctx.ppy;
    let rfMean = 0;
    for (let i = 0; i < rfSlice.length; i++) rfMean += rfSlice[i];
    const rfAnnPct = rfSlice.length ? rfMean / rfSlice.length * GLOBAL_QUANT_CONFIG.TRADING_DAYS * 100 : 3;

    const years = Math.max(1 / 365.25, QuantUtils.daysBetween(ctx.dates[s], ctx.dates[e]) / 365.25);
    const twrCagr = (Math.pow(Math.max(1e-9, twr[len - 1]), 1 / years) - 1) * 100;
    let peak = 0, mdd = 0;
    for (let t = 0; t < len; t++) {
      if (twr[t] > peak) peak = twr[t];
      const dd = peak > 0 ? (twr[t] - peak) / peak : 0;
      if (dd < mdd) mdd = dd;
    }
    const an = InstitutionalAnalyticsEngine.analyze(rets, bench, rfSlice, ppy);
    let exMean = 0, exM2 = 0, exM3 = 0, exM4 = 0;
    const nRetObs = rets.length;
    if (nRetObs >= 4) {
      for (let i = 0; i < nRetObs; i++) exMean += rets[i] - rfSlice[i];
      exMean /= nRetObs;
      for (let i = 0; i < nRetObs; i++) {
        const d = (rets[i] - rfSlice[i]) - exMean;
        const d2 = d * d;
        exM2 += d2; exM3 += d2 * d; exM4 += d2 * d2;
      }
      exM2 /= nRetObs; exM3 /= nRetObs; exM4 /= nRetObs;
    }
    const excessSkew = exM2 > 1e-16 ? exM3 / Math.pow(exM2, 1.5) : 0;
    const excessKurt = exM2 > 1e-16 ? Math.max(1, exM4 / (exM2 * exM2)) : 3;
    const up = InstitutionalAnalyticsEngine.ulcerAndPain(twr, twrCagr, rfAnnPct);
    const xirr = XIRRSolver.compute(sim.flows, sim.flowDates, sim.finalVal, ctx.dates[e]);
    // ①축 초과수익 기준: 같은 입금 흐름을 원화 무위험 계좌(일복리 CD91/기준금리)에 넣었을 때의 XIRR
    // (자금가중 XIRR 에서 시간평균 rf 를 빼면 고금리 초기에 입금이 적은 적립식에서 기준이 과대 → 같은 현금흐름 기준으로 맞춤)
    const rfXirr = this.riskFreeXirr(sim, ctx, s, e);
    const ff = extra.skipFF ? FamaFrenchEngine.empty('생략') : FamaFrenchEngine.solve(usd, retDates, extra.proxyUsd);

    const monthlyR = [], monthDays = [], monthLabels = [], monthlyActual = [], monthlyInvested = [];
    let prevEnd = 1, daysInMonth = 0;
    for (let t = 0; t < len; t++) {
      const i = s + t;
      daysInMonth++;
      const isLast = (t === len - 1) || ctx.dates[i].substring(0, 7) !== ctx.dates[i + 1].substring(0, 7);
      if (isLast) {
        monthlyR.push(prevEnd > 0 ? twr[t] / prevEnd - 1 : 0);
        monthDays.push(daysInMonth);
        monthLabels.push(ctx.dates[i].substring(0, 7));
        monthlyActual.push(sim.values[t]);
        monthlyInvested.push(sim.invested[t]);
        prevEnd = twr[t];
        daysInMonth = 0;
      }
    }
    const fullIdx = [];
    for (let m = 0; m < monthlyR.length; m++) {
      const isEdge = (m === 0 || m === monthlyR.length - 1);
      if (!isEdge || monthDays[m] >= 15) fullIdx.push(m);
    }
    const poolR = fullIdx.length >= 2 ? fullIdx.map(m => monthlyR[m]) : monthlyR.slice();
    const firstDay = parseInt(ctx.dates[s].substring(8, 10), 10);
    const lastDay = parseInt(ctx.dates[e].substring(8, 10), 10);
    const firstMonthFrac = (monthlyR.length > 0 && firstDay > 5 && monthDays[0] < 18) ? Math.min(1, monthDays[0] / 21) : 1;
    const lastMonthFrac = (monthlyR.length > 0 && lastDay < 25 && monthDays[monthlyR.length - 1] < 18) ? Math.min(1, monthDays[monthlyR.length - 1] / 21) : 1;

    let monteCarlo;
    if (extra.skipMC) {
      monteCarlo = {
        active: false, afterTax: false,
        p5: 0, p25: 0, p50: 0, p75: 0, p95: 0, p5Multiple: 0,
        lossProb: 0, actualPercentile: 50, mddP50: 0, mddP95: 0,
        avgInvested: 0, p5Xirr: 0, blockLen: 1, iterations: 0, fanChart: null
      };
    } else {
      const cfgSeed = extra.config
        ? JSON.stringify({ ic: extra.config.investConfig, tx: !!extra.config.taxEnabled, th: extra.config.taxHarvest !== false, fee: extra.config.brokerFee, sp: extra.config.fxSpread })
        : '';
      // 시드에 구성비를 넣지 않는다: 같은 실행의 모든 전략이 같은 월 추출 순서(공통 난수)를 쓰면 전략 간 점수 차이에서 난수 오차가 상쇄된다
      const seed = QuantUtils.hashString(`${ctx.dates[s]}|${ctx.dates[e]}|${cfgSeed}`);
      const activeAlloc = Object.entries(spec.allocations).filter(([, w]) => w > 0);
      const wSum = activeAlloc.reduce((acc, [, w]) => acc + w, 0) || 1;
      let wUS = 0, wKrSt = 0;
      for (const [k, w] of activeAlloc) {
        if (!QuantUtils.isDomestic(k)) wUS += w / wSum;
        else if (QuantUtils.isKrStock(k)) wKrSt += w / wSum;
      }
      const usDivRateM = (sim.avgUsVal > 0 && monthlyR.length > 0 && wUS > 0)
        ? Math.min(0.02, (sim.usDivNetKrw || 0) / (sim.avgUsVal * monthlyR.length))
        : 0;
      // 리밸런싱 실현이익만 더하던 이전 근사는 실현손실·양도세 납부 매도로 빠져나간 취득가를 빼지 못해
      // 변동성 큰 리밸런싱 믹스에서 세후 청산금을 3~5% 과대평가 → 실제 경로의 청산 과세 이익에 맞춰 역산한다.
      const legacyStep = (spec.rebalanceFreq !== 'none' && activeAlloc.length > 1 && sim.avgUsVal > 0 && monthlyR.length > 0 && wUS > 0)
        ? Math.min(0.15, (sim.usRebalRealizedPosKrw || 0) / (sim.avgUsVal * monthlyR.length))
        : 0;
      const liqConfig = extra.config
        ? {
            taxEnabled: !!extra.config.taxEnabled,
            taxHarvest: extra.config.taxHarvest !== false,
            wUS, wKrSt,
            fee: extra.config.brokerFee || 0,
            krFee: (extra.config.brokerFee || 0) > 0 ? Math.min(extra.config.brokerFee, GLOBAL_QUANT_CONFIG.KR_BROKER_FEE_CAP) : 0,
            krSellTax: QuantUtils.krSellTaxRate(ctx.dates[e]),
            spread: extra.config.fxSpread || 0,
            usDivRateM, usRebalStepFracM: legacyStep,
            harvestMask: Uint8Array.from(monthLabels, lb => (lb.substring(5, 7) === '12' && lb.substring(0, 4) < ctx.dates[e].substring(0, 4)) ? 1 : 0)
          }
        : null;
      if (liqConfig && liqConfig.taxEnabled && wUS > 0 && sim.flows.length === monthlyR.length && isFinite(sim.liqTaxableGainKrw)) {
        const cal = MonteCarloEngine.calibrateBasisStep(monthlyR, sim.flows, liqConfig, sim.liqTaxableGainKrw);
        if (cal !== null) { liqConfig.usRebalStepFracM = cal; liqConfig.basisCalibrated = true; }
      }
      monteCarlo = MonteCarloEngine.run(poolR, {
        totalMonths: monthlyR.length,
        firstMonthFrac,
        lastMonthFrac,
        investConfig: extra.config?.investConfig || null,
        fallbackFlows: sim.flows,
        flowDates: sim.flowDates,
        finalDate: ctx.dates[e],
        seed,
        iterations: extra.mcIterations || GLOBAL_QUANT_CONFIG.MC_ITERATIONS,
        actualFinal: extra.config?.taxEnabled ? sim.finalVal : sim.grossFinal,
        actualGrossFinal: sim.grossFinal,
        actualInvested: sim.investedKrw,
        liqConfig,
        recordPaths: !extra.skipFanChart,
        monthLabels,
        actualSeries: monthlyActual,
        investedSeries: monthlyInvested
      });
      if (monteCarlo.active && !monteCarlo.hasPathwiseP5Xirr) {
        const icMode = extra.config?.investConfig?.mode;
        const p5TargetVal = (icMode === 'dynamicDCA' && sim.investedKrw > 0 && monteCarlo.p5Multiple > 0)
          ? monteCarlo.p5Multiple * sim.investedKrw
          : monteCarlo.p5;
        monteCarlo.p5Xirr = XIRRSolver.compute(sim.flows, sim.flowDates, p5TargetVal, ctx.dates[e]);
      }
    }

    const synthMeta = Object.keys(spec.allocations)
      .filter(k => spec.allocations[k] > 0 && ctx.synthInfo[k] && ctx.synthInfo[k].realIdx > s)
      .map(k => ({ ticker: k, method: ctx.synthInfo[k].method, realDate: ctx.dates[ctx.synthInfo[k].realIdx] }));
    const allocEntries = Object.entries(spec.allocations).filter(([, w]) => w > 0);
    const allocWSum = allocEntries.reduce((acc, [, w]) => acc + w, 0) || 1;
    const totalDaysSpan = Math.max(1, e - s);
    let synthRatio = 0, factorSynthRatio = 0;
    const synthByMethod = {};
    for (const [k, w] of allocEntries) {
      const si = ctx.synthInfo[k];
      if (!si || si.realIdx <= s) continue;
      const ov = Math.max(0, Math.min(e, si.realIdx) - Math.max(s, si.fromIdx)) / totalDaysSpan;
      const frac = (w / allocWSum) * ov;
      synthRatio += frac;
      if (si.method !== 'index_tracking') factorSynthRatio += frac;
      synthByMethod[si.method] = (synthByMethod[si.method] || 0) + frac;
    }
    // 모델 추정(팩터 회귀·레버리지 수식·듀레이션·유사 지수 대체) 백필 비중이 기준 이상이면 실데이터 전략과 같은 줄에서 순위를 매기지 않는다.
    // 동일 지수의 실데이터를 보수 차이만 조정해 잇는 지수 추종 백필(index_tracking)은 실데이터에 준하는 것으로 본다.
    const rankEligible = factorSynthRatio < GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX;

    const res = {
      ticker: spec.key, name: spec.name, isMix: !!spec.isMix, allocations: spec.allocations, rebalanceFreq: spec.rebalanceFreq,
      investedKrw: sim.investedKrw, finalVal: sim.finalVal, grossFinal: sim.grossFinal,
      cumulativeReturn: sim.investedKrw > 0 ? (sim.finalVal - sim.investedKrw) / sim.investedKrw * 100 : 0,
      annualizedXIRR: xirr, twrCagr, twrMdd: mdd * 100,
      sharpe: an.sharpe, sortino: an.sortino, treynor: an.treynor, omega: an.omega, omegaExcess: an.omegaExcess,
      trackingError: an.trackingError, informationRatio: an.informationRatio, cvar95: an.cvar95, volAnn: an.volAnn,
      ulcerIndex: up.ulcerIndex, painRatio: up.painRatio, ff,
      rollingSharpe: extra.skipRolling ? [] : InstitutionalAnalyticsEngine.rollingSharpe(rets, rfSlice, retDates, ppy),
      portfolioValues: sim.values, investedSeries: sim.invested, twrSeries: twr,
      monteCarlo, taxesPaid: sim.taxesPaid, feesPaid: sim.feesPaid, divNetKrw: sim.divNetKrw, divTaxKrw: sim.divTaxKrw,
      sellTaxKrw: sim.sellTaxKrw || 0,
      maxAnnualDivKrw: sim.maxAnnualDivKrw || 0,
      excessSkew, excessKurt, nRetObs,
      rfAnnPct, rfXirr, synthMeta, synthRatio, factorSynthRatio, synthByMethod, rankEligible
    };
    const sc = QuantScoreEngine.calculate(res, periodMonths, rfAnnPct);
    res.score = sc.total;
    res.scoreBreakdown = sc;
    return res;
  }

  /** 공식 팩터 관측치가 60일 미만인 구간에서만 쓰는 ETF 대리 팩터 수익률 (충분하면 null) */
  static proxyFactors(ctx, s, e) {
    if (FactorData.available()) {
      let n = 0;
      for (let i = s + 1; i <= e && n < 60; i++) if (FactorData.hasFF6(ctx.dates[i])) n++;
      if (n >= 60) return null;
    }
    const out = {};
    ['SPY', 'IWM', 'SCHD'].forEach(k => { const r = this.usdTR(ctx, k, s, e); if (r) out[k] = r; });
    return out;
  }

  static BASELINE = 'SPY';

  /** 종합점수 비교 기준: 같은 기간·입금·세금 조건의 SPY 100% (이미 실행한 결과가 있으면 그대로 사용) */
  static runBaseline(ctx, config, periodMonths, results = null) {
    const k = this.BASELINE;
    if (results && results[k] && !results[k].isMix) return results[k];
    const P = ctx.prices[k], { s, e } = ctx;
    if (!P || !(P[s] > 0) || !(P[e] > 0)) return null;
    const spec = { key: k, name: TICKER_UNIVERSE[k]?.name || k, allocations: { [k]: 100 }, rebalanceFreq: 'none', isMix: false };
    const sim = PortfolioSimulator.run(spec, ctx, config, s, e);
    return this.analyzeSim(spec, sim, ctx, s, e, periodMonths, { config, proxyUsd: this.proxyFactors(ctx, s, e), skipRolling: true, skipFanChart: true });
  }

  static HALF_MIN_MONTHS = 24;

  /**
   * 점수의 안정성: 검증 기간을 달력 월 경계에서 전반·후반으로 나눠 각각 처음부터 다시 투자한 점수(표본 보정 전).
   * 전체 기간 점수 하나만으로는 순위가 특정 시기의 운인지 알 수 없다. 절반이 24개월 미만이면 null.
   */
  static async halfScores(specs, ctx, config, { onProgress = null, isCancelled = null } = {}) {
    const { s, e, dates } = ctx;
    let m = s + Math.floor((e - s) / 2);
    while (m < e && dates[m].substring(0, 7) === dates[m - 1].substring(0, 7)) m++;
    const parts = [[s, m - 1], [m, e]].map(([a, b]) => ({ a, b, months: Math.round(QuantUtils.daysBetween(dates[a], dates[b]) / 30.44) }));
    if (parts.some(p => p.months < this.HALF_MIN_MONTHS)) return null;
    parts.forEach(p => { p.bench = this.benchmarkKRW(ctx, p.a, p.b); p.proxyUsd = this.proxyFactors(ctx, p.a, p.b); });
    const scores = {};
    for (let k = 0; k < specs.length; k++) {
      await QuantUtils.yieldToEventLoop();
      if (isCancelled && isCancelled()) return null;
      scores[specs[k].key] = parts.map(p => {
        const sim = PortfolioSimulator.run(specs[k], ctx, config, p.a, p.b);
        return this.analyzeSim(specs[k], sim, ctx, p.a, p.b, p.months, { bench: p.bench, proxyUsd: p.proxyUsd, config, skipRolling: true, skipFanChart: true, mcIterations: 2000 }).scoreBreakdown.rawTotal;
      });
      if (onProgress) onProgress((k + 1) / specs.length);
    }
    return { ranges: parts.map(p => [dates[p.a], dates[p.b]]), scores };
  }

  // 몬테카를로 반복은 100회로 줄여도 오차 추정이 0.2점 안쪽으로 같고, 재추출 80회면 160회 결과와 약 1점 안쪽으로 같다. 전략이 많으면 시간을 위해 40회
  static UNCERTAINTY = { block: 126, reps: 80, manySpecs: 12, manyReps: 40, mcIterations: 100, minMonths: 36 };

  /**
   * 점수 차이의 표본 오차: 과거가 조금 다르게 펼쳐졌다면 'SPY 와의 점수 차이'가 얼마나 달라졌을지.
   * 검증 기간의 거래일을 평균 126일(약 6개월) 길이의 덩어리로 다시 뽑아(정상 부트스트랩) 새 역사를 만들고, 같은 역사에서
   * 모든 전략과 SPY 를 처음부터 다시 투자해 채점한다. 가격·배당·환율·무위험금리를 같은 날짜끼리 묶어 뽑으므로 자산 간 상관이 유지된다.
   * 반환 band = 1.96 × (차이의 표준편차) → 95% 오차. 팩터 알파(①축 최대 2.4점)는 날짜에 묶인 팩터 자료가 필요해 재추출에서 뺐다.
   * 기간이 36개월 미만이면 덩어리 수가 너무 적어 null.
   */
  static async scoreUncertainty(specs, ctx, config, periodMonths, { onProgress = null, isCancelled = null, reps = null } = {}) {
    const { s, e } = ctx, U = this.UNCERTAINTY, B = this.BASELINE;
    if (periodMonths < U.minMonths || !ctx.prices[B] || !(ctx.prices[B][s] > 0)) return null;
    const all = specs.filter(sp => sp.key !== B || sp.isMix).concat([{ key: B, name: B, allocations: { [B]: 100 }, rebalanceFreq: 'none', isMix: false }]);
    if (!reps) reps = all.length > U.manySpecs ? U.manyReps : U.reps;
    const keys = [...new Set(all.flatMap(sp => Object.keys(sp.allocations)))];
    const N = ctx.dates.length;
    const ratio = (cur, prev) => (cur > 0 && prev > 0 ? cur / prev : 1);
    const src = keys.map(k => {
      const P = ctx.prices[k], D = ctx.divs[k], g = new Float64Array(N).fill(1), y = new Float64Array(N);
      for (let i = s + 1; i <= e; i++) { g[i] = ratio(P[i], P[i - 1]); y[i] = P[i - 1] > 0 && D ? D[i] / P[i - 1] : 0; }
      // 달력 첫날보다 며칠 늦게 시세가 시작하는 종목(예: 미국 달력 2000-01-03, 국내 종목 2000-01-04)은 첫 시세 날부터 이어 붙인다.
      // 첫날 가격 0 에서 곱해 나가면 끝까지 0 이 되어 '한 번도 투자하지 못한 현금'의 점수가 나온다
      let fv = s;
      while (fv < e && !(P[fv] > 0)) fv++;
      return { k, g, y, fv };
    });
    const gFx = new Float64Array(N).fill(1);
    for (let i = s + 1; i <= e; i++) gFx[i] = ratio(ctx.fx[i], ctx.fx[i - 1]);
    const rng = QuantUtils.mulberry32(QuantUtils.hashString(`score-boot:${ctx.dates[s]}|${ctx.dates[e]}`));
    const span = e - s, pick = () => s + 1 + Math.floor(rng() * span);
    const draws = {};
    all.forEach(sp => { draws[sp.key] = []; });
    for (let r = 0; r < reps; r++) {
      const idx = new Int32Array(N);
      for (let i = s + 1, j = pick(); i <= e; i++) { idx[i] = j; j = rng() < 1 / U.block ? pick() : (j >= e ? s + 1 : j + 1); }
      const prices = { ...ctx.prices }, divs = { ...ctx.divs }, fx = Float64Array.from(ctx.fx), rf = Float64Array.from(ctx.rf);
      for (const { k, g, y, fv } of src) {
        const P = Float64Array.from(ctx.prices[k]), D = new Float64Array(N);
        for (let i = fv + 1; i <= e; i++) { P[i] = P[i - 1] * g[idx[i]]; D[i] = P[i - 1] * y[idx[i]]; }
        prices[k] = P; divs[k] = D;
      }
      for (let i = s + 1; i <= e; i++) { fx[i] = fx[i - 1] * gFx[idx[i]]; rf[i] = ctx.rf[idx[i]]; }
      const c2 = { ...ctx, prices, divs, fx, rf }, bench = this.benchmarkKRW(c2, s, e);
      for (let q = 0; q < all.length; q++) {
        await QuantUtils.yieldToEventLoop();
        if (isCancelled && isCancelled()) return null;
        const sim = PortfolioSimulator.run(all[q], c2, config, s, e);
        const res = this.analyzeSim(all[q], sim, c2, s, e, periodMonths, { bench, config, skipFF: true, skipRolling: true, skipFanChart: true, mcIterations: U.mcIterations });
        draws[all[q].key].push(res.scoreBreakdown.total);
        if (onProgress) onProgress((r * all.length + q + 1) / (reps * all.length));
      }
    }
    const sd = (a) => { const m = a.reduce((x, v) => x + v, 0) / a.length; return Math.sqrt(a.reduce((x, v) => x + (v - m) ** 2, 0) / (a.length - 1)); };
    const byKey = {};
    all.forEach(sp => {
      const a = draws[sp.key], gap = a.map((v, r) => v - draws[B][r]);
      const isB = sp.key === B && !sp.isMix;
      byKey[sp.key] = { levelSe: sd(a), se: isB ? 0 : sd(gap), band: isB ? 0 : 1.96 * sd(gap), abovePct: isB ? null : gap.filter(v => v > 0).length / reps * 100 };
    });
    return { reps, blockDays: U.block, byKey };
  }

  static async runAll(specs, ctx, config, periodMonths, onProgress) {
    const s = ctx.s, e = ctx.e;
    const bench = this.benchmarkKRW(ctx, s, e);
    const proxyUsd = this.proxyFactors(ctx, s, e);
    const results = {};
    for (let k = 0; k < specs.length; k++) {
      await QuantUtils.yieldToEventLoop();
      const spec = specs[k];
      const sim = PortfolioSimulator.run(spec, ctx, config, s, e);
      results[spec.key] = this.analyzeSim(spec, sim, ctx, s, e, periodMonths, { bench, proxyUsd, config });
      if (onProgress) onProgress((k + 1) / specs.length);
    }
    return results;
  }
}

/* ----------------------------------------------------------------------------
 * AI 최적화기
 * -------------------------------------------------------------------------- */
function __fastSim(rets, idx, w, N, monthFlag, rebalFlag, isDCA, ppy, rfMean, buf) {
  const k = idx.length;
  const h = buf;
  for (let a = 0; a < k; a++) h[a] = 0;
  let twr = 1, peak = 1, maxDD = 0, wMean = 0, wM2 = 0, sumDown = 0, sumDDsq = 0, invested = 0, post = 0;
  for (let t = 0; t <= N; t++) {
    let pre = 0;
    for (let a = 0; a < k; a++) pre += h[a];
    if (t > 0) {
      const r = post > 0 ? pre / post - 1 : 0;
      twr *= 1 + r;
      const ex = r - rfMean;
      const d1 = ex - wMean;
      wMean += d1 / t;
      wM2 += d1 * (ex - wMean);
      if (ex < 0) sumDown += ex * ex;
      if (twr > peak) peak = twr;
      const dd = twr / peak - 1;
      if (dd < maxDD) maxDD = dd;
      sumDDsq += dd * dd * 1e4;
    }
    if (monthFlag[t]) {
      const dep = isDCA ? 1 : (t === 0 ? 1 : 0);
      invested += dep;
      const total = pre + dep;
      if (t === 0 || rebalFlag[t]) { for (let a = 0; a < k; a++) h[a] = total * w[a]; }
      else if (dep > 0) { for (let a = 0; a < k; a++) h[a] += dep * w[a]; }
    }
    post = 0;
    for (let a = 0; a < k; a++) post += h[a];
    if (t < N) for (let a = 0; a < k; a++) h[a] *= 1 + rets[idx[a]][t];
  }
  const n = Math.max(1, N);
  const dof = Math.max(1, n - 1);
  const vol = Math.sqrt(Math.max(0, wM2) / dof * ppy);
  const dvol = Math.sqrt(sumDown / n * ppy);
  const years = Math.max(0.05, N / ppy);
  return {
    cagr: (Math.pow(Math.max(1e-9, twr), 1 / years) - 1) * 100,
    mdd: -maxDD * 100,
    sharpe: vol > 1e-12 ? Math.max(-20, Math.min(20, wMean * ppy / vol)) : 0,
    sortino: dvol > 1e-12 ? Math.max(-10, Math.min(10, wMean * ppy / dvol)) : (wMean > 0 ? 10 : (wMean < 0 ? -10 : 0)),
    ulcer: Math.sqrt(sumDDsq / n),
    multiple: invested > 0 ? post / invested : 0
  };
}

function __optScreen(P) {
  const { keys, rets, N, monthFlag, rebalFlag, isDCA, ppy, rfMean, anchors } = P;
  const K = keys.length;
  // DSR 시행 집계: 앞선 스크리닝에서 이미 평가한 조합(자산명:비중 키)은 후보 탐색에는 쓰되 시행 수·샤프 분산에는 다시 세지 않는다
  const skipTrials = new Set(P.skipTrialKeys || []);
  const trialKeys = P.returnTrialKeys ? [] : null;
  let trials = 0;
  const buf = new Float64Array(Math.max(8, K));
  const TOP = 10;
  const lists = { ret: [], mdd: [], sharpe: [], sortino: [], score: [] };
  const seen = new Set();
  let evaluated = 0;
  // 전체 시행의 (연환산) 샤프 분산 — Deflated Sharpe Ratio 의 기대 최대 샤프(SR0) 산출용 (Welford)
  let srN = 0, srMean = 0, srM2 = 0;
  const sortRet = (m) => (isDCA ? m.multiple : m.cagr);
  const fastScore = (m) => m.sharpe * 0.4 + m.sortino * 0.3 - m.ulcer * 0.05 + m.cagr * 0.02;
  const push = (arr, item, better) => {
    let pos = arr.length;
    while (pos > 0 && better(item, arr[pos - 1])) pos--;
    if (pos < TOP) { arr.splice(pos, 0, item); if (arr.length > TOP) arr.pop(); }
  };
  const evalAlloc = (idx, wPct) => {
    const pairs = idx.map((a, j) => [a, wPct[j]]).filter(p => p[1] > 0).sort((x, y) => x[0] - y[0]);
    const key = pairs.map(p => p[0] + ':' + p[1]).join('|');
    if (seen.has(key)) return null;
    seen.add(key);
    const ii = pairs.map(p => p[0]);
    const ww = pairs.map(p => p[1] / 100);
    const m = __fastSim(rets, ii, ww, N, monthFlag, rebalFlag, isDCA, ppy, rfMean, buf);
    evaluated++;
    const nameKey = pairs.map(p => keys[p[0]] + ':' + p[1]).join('|');
    if (!skipTrials.has(nameKey)) {
      trials++;
      if (trialKeys) trialKeys.push(nameKey);
      if (isFinite(m.sharpe)) { srN++; const d1 = m.sharpe - srMean; srMean += d1 / srN; srM2 += d1 * (m.sharpe - srMean); }
    }
    const item = { alloc: pairs, m };
    push(lists.ret, item, (a, b) => sortRet(a.m) > sortRet(b.m));
    push(lists.mdd, item, (a, b) => a.m.mdd < b.m.mdd || (a.m.mdd === b.m.mdd && a.m.sharpe > b.m.sharpe));
    push(lists.sharpe, item, (a, b) => a.m.sharpe > b.m.sharpe);
    push(lists.sortino, item, (a, b) => a.m.sortino > b.m.sortino);
    push(lists.score, item, (a, b) => fastScore(a.m) > fastScore(b.m));
    return m;
  };
  const single = [];
  for (let a = 0; a < K; a++) single.push({ a, m: evalAlloc([a], [100]) || __fastSim(rets, [a], [1], N, monthFlag, rebalFlag, isDCA, ppy, rfMean, buf) });
  const topBy = (fn, n) => single.slice().sort((x, y) => fn(y.m) - fn(x.m)).slice(0, n).map(x => x.a);
  const pairs = (pool, step) => {
    for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++)
      for (let w = step; w <= 100 - step; w += step) evalAlloc([pool[i], pool[j]], [w, 100 - w]);
  };
  const triples = (pool, step) => {
    for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) for (let k = j + 1; k < pool.length; k++)
      for (let w1 = step; w1 <= 100 - 2 * step; w1 += step) for (let w2 = step; w2 <= 100 - w1 - step; w2 += step)
        evalAlloc([pool[i], pool[j], pool[k]], [w1, w2, 100 - w1 - w2]);
  };
  const byRet = topBy(sortRet, 10);
  const byMdd = topBy(m => -m.mdd, 10);
  (anchors || []).forEach(a => { if (!byMdd.includes(a)) byMdd.push(a); });
  const bySharpe = topBy(m => m.sharpe, 10);
  pairs(byRet, 5); triples(byRet.slice(0, 6), 10);
  pairs(byMdd, 5); triples(byMdd.slice(0, 6), 10);
  pairs(bySharpe, 5); triples(bySharpe.slice(0, 6), 10);
  const balanced = Array.from(new Set([...bySharpe.slice(0, 8), ...byRet.slice(0, 6), ...byMdd.slice(0, 6), ...(anchors || [])]));
  pairs(balanced, 10); triples(balanced.slice(0, 10), 10);
  return { lists, evaluated, trials, trialKeys, srStats: { n: srN, mean: srMean, m2: srM2 } };
}

class PortfolioOptimizerEngine {
  static _activeWorker = null;
  static _activeWorkerUrl = null;
  static _activeReject = null;

  static cancelScreen() {
    if (this._activeReject) {
      const rej = this._activeReject;
      this._activeReject = null;
      rej(new Error('cancelled'));
    }
    if (this._activeWorker) {
      try { this._activeWorker.terminate(); } catch { /* noop */ }
      this._activeWorker = null;
    }
    if (this._activeWorkerUrl) {
      try { URL.revokeObjectURL(this._activeWorkerUrl); } catch { /* noop */ }
      this._activeWorkerUrl = null;
    }
  }

  static async screen(payload) {
    this.cancelScreen();
    const run = () => __optScreen(payload);
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined') { await QuantUtils.yieldToEventLoop(); return run(); }
    let url = null, worker = null;
    try {
      const src = `${__fastSim.toString()}\n${__optScreen.toString()}\nself.onmessage=(e)=>{try{self.postMessage({ok:true,res:__optScreen(e.data)});}catch(err){self.postMessage({ok:false,err:String(err)});}};`;
      url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      worker = new Worker(url);
      this._activeWorker = worker;
      this._activeWorkerUrl = url;
      return await new Promise((resolve, reject) => {
        this._activeReject = reject;
        const to = setTimeout(() => reject(new Error('worker timeout')), 180000);
        worker.onmessage = (ev) => { clearTimeout(to); this._activeReject = null; ev.data.ok ? resolve(ev.data.res) : reject(new Error(ev.data.err)); };
        worker.onerror = (err) => { clearTimeout(to); this._activeReject = null; reject(err); };
        worker.postMessage(payload);
      });
    } catch (err) {
      if (err && err.message === 'cancelled') throw err;
      console.warn('[Optimizer] 워커 실행 실패 → 메인 스레드로 대체', err);
      await QuantUtils.yieldToEventLoop();
      return run();
    } finally {
      if (this._activeWorker === worker) { this._activeWorker = null; this._activeWorkerUrl = null; this._activeReject = null; }
      if (worker) try { worker.terminate(); } catch { /* noop */ }
      if (url) try { URL.revokeObjectURL(url); } catch { /* noop */ }
    }
  }

  /**
   * 표본 외 급락(과최적화 의심) 판정
   *  - 학습 샤프 > 0: 표본 외 샤프가 절반 미만으로 떨어지면 급락
   *  - 학습 샤프 ≤ 0: 비율 비교는 부호가 뒤집히므로(−0.32 → −0.18 개선도 '급락' 오탐) 0.3 이상 추가 하락할 때만 급락
   *  - 표본 외 CAGR < 0: 학습 구간 CAGR 이 양수였거나 표본 외 샤프도 하락한 경우에만 급락 근거로 인정
   */
  static isOosDegraded(trainSharpe, trainCagr, test) {
    if (!test || !isFinite(test.sharpe)) return false;
    const sharpeDrop = trainSharpe > 0 ? test.sharpe < trainSharpe * 0.5 : test.sharpe < trainSharpe - 0.3;
    const cagrTurnedNeg = test.cagr < 0 && (trainCagr > 0 || test.sharpe < trainSharpe);
    return !!(sharpeDrop || cagrTurnedNeg);
  }

  static universeKeys(type, selected) {
    const all = Object.keys(TICKER_UNIVERSE).filter(t => t !== 'KOSPI');
    if (type === 'etf_only') return all.filter(t => ['index_etf', 'leveraged_etf', 'bond_commodity'].includes(TICKER_UNIVERSE[t].category));
    if (type === 'stocks_only') return all.filter(t => ['us_top', 'kr_top'].includes(TICKER_UNIVERSE[t].category));
    if (type === 'selected') return (selected && selected.length) ? selected.slice() : all;
    return all;
  }

  static async optimize(p) {
    const { startMonth, endMonth, universeType, selectedTickers, rebalanceFreq, excludeSynthetic, config, onProgress, isCancelled } = p;
    const cancelled = () => typeof isCancelled === 'function' && isCancelled();
    const report = (v, msg) => { if (onProgress) onProgress(v, msg); };
    // 화면 실행과 같은 정적 규칙(상장 월·백필 하한)을 먼저 적용 — 원본에 상장 전 정체 가격이 남아 있는 종목(KB금융 등)이
    // 낮은 변동성 덕에 1위로 뽑힌 뒤, 그 조합을 '적용'하면 백테스트가 실행을 거부하는 괴리를 막는다
    const keysAll = this.universeKeys(universeType, selectedTickers);
    const staticExcluded = keysAll.filter(k => DataAvailability.isStaticallyUnavailable(k, startMonth));
    const keys0 = keysAll.filter(k => !staticExcluded.includes(k));
    if (keys0.length === 0) return { error: `선택한 자산 모두 ${startMonth} 시점에 데이터가 없습니다 (상장 월·백필 하한 기준).`, staticExcluded };
    const startYear = parseInt(startMonth.substring(0, 4), 10);
    const curYear = MarketDataFetcher.maxAvailableYear();
    const needTail = MarketDataFetcher.needsRecentTail(keys0, endMonth);
    report(0.05, '시세 로딩');
    const fm = FactorData.meta();
    const ffEnd = fm ? ([fm.ffLast, fm.momLast].filter(Boolean).sort()[0] || '') : '';
    const needProxyKeys = !FactorData.available() || !ffEnd || QuantUtils.daysBetween(`${startMonth}-01`, ffEnd) < 160;
    const extraKeys = needProxyKeys ? ['SPY', 'IWM', 'SCHD'] : ['SPY'];
    const loaded = await DataPipeline.load(keys0.concat(extraKeys), startYear, curYear, { offlineOnly: !needTail });
    if (cancelled()) return { cancelled: true };
    const { dates } = CalendarBuilder.build(loaded.raw, keys0.filter(k => loaded.raw[k]), `${startMonth}-01`);
    if (dates.length < 60) return { error: '해당 기간의 거래일 데이터가 부족합니다.' };
    const processed = MultiFactorSynthesisEngine.process(loaded.raw, dates);
    const s = 0;
    const e = QuantUtils.lastIndexLE(dates, `${endMonth}-31`);
    if (e - s < 60) return { error: '선택 기간이 너무 짧습니다 (최소 약 3개월).' };
    const ctx = BacktestRunner.buildContext(dates, processed, loaded.fx, s, e);

    const synthOverlap = (k, a, b) => {
      const si = processed.synthInfo[k];
      if (!si) return 0;
      const lo = Math.max(a, si.fromIdx), hi = Math.min(b, si.realIdx);
      return hi > lo ? (hi - lo) / Math.max(1, b - a) : 0;
    };
    const valid = keys0.filter(k => {
      if (!loaded.raw[k] || DataAvailability.check([k], processed, dates, s).length) return false;
      if (excludeSynthetic && synthOverlap(k, s, e) > 0) return false;
      return true;
    });
    if (valid.length === 0) return { error: '선택 기간 전체에 데이터가 있는 자산이 없습니다.' };

    const years = QuantUtils.daysBetween(dates[s], dates[e]) / 365.25;
    const trainE = years >= 4 ? s + Math.floor((e - s) * 0.7) : e;
    const hasTest = trainE < e;
    const isDCA = config.investConfig.mode !== 'lumpSum';
    const divW = (k) => config.taxEnabled ? (QuantUtils.isDomestic(k) ? GLOBAL_QUANT_CONFIG.KR_DIV_TAX : GLOBAL_QUANT_CONFIG.US_DIV_WITHHOLDING) : 0;
    const krwRets = (k, a, b) => {
      const Pp = processed.prices[k], Dd = processed.divs[k], w = divW(k), dom = QuantUtils.isDomestic(k);
      const out = new Float64Array(b - a);
      for (let i = a; i < b; i++) {
        const tr = Pp[i] > 0 ? (Pp[i + 1] + Dd[i + 1] * (1 - w)) / Pp[i] : 1;
        out[i - a] = tr * (dom ? 1 : ctx.fx[i + 1] / ctx.fx[i]) - 1;
      }
      return out;
    };
    const flags = (a, b) => {
      const mf = new Uint8Array(b - a + 1), rb = new Uint8Array(b - a + 1);
      for (let i = a; i <= b; i++) {
        if (i === a || ctx.isNewMonth[i]) {
          mf[i - a] = 1;
          rb[i - a] = PortfolioSimulator.shouldRebalance(rebalanceFreq, dates[i]) ? 1 : 0;
        }
      }
      return { mf, rb };
    };
    const rfMeanOf = (a, b) => { let m = 0; for (let i = a + 1; i <= b; i++) m += ctx.rf[i]; return m / Math.max(1, b - a); };

    // 모델 추정 백필 자산이 섞여 있으면 실데이터(지수 추종 백필 포함) 자산만으로 한 번 더 스크리닝해 순위 대상 후보를 확보
    const modelOverlap = (k) => {
      const si = processed.synthInfo[k];
      return si && si.method !== 'index_tracking' ? synthOverlap(k, s, trainE) : 0;
    };
    const realKeys = valid.filter(k => modelOverlap(k) < GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX);
    const needRealScreen = realKeys.length > 0 && realKeys.length < valid.length;

    report(0.15, '고속 스크리닝');
    const trFlags = flags(s, trainE);
    const anchors = ['TLT', 'GLD', 'SCHD', 'JEPI'].map(k => valid.indexOf(k)).filter(i => i >= 0);
    const screen = await this.screen({
      keys: valid, rets: valid.map(k => krwRets(k, s, trainE)), N: trainE - s,
      monthFlag: trFlags.mf, rebalFlag: trFlags.rb, isDCA, ppy: ctx.ppy, rfMean: rfMeanOf(s, trainE), anchors,
      returnTrialKeys: needRealScreen
    });
    if (cancelled()) return { cancelled: true };

    let screenReal = null;
    if (needRealScreen) {
      report(0.25, '실데이터 자산 스크리닝');
      screenReal = await this.screen({
        keys: realKeys, rets: realKeys.map(k => krwRets(k, s, trainE)), N: trainE - s,
        monthFlag: trFlags.mf, rebalFlag: trFlags.rb, isDCA, ppy: ctx.ppy, rfMean: rfMeanOf(s, trainE),
        anchors: ['TLT', 'GLD', 'SCHD', 'JEPI'].map(k => realKeys.indexOf(k)).filter(i => i >= 0),
        skipTrialKeys: screen.trialKeys || []
      });
      if (cancelled()) return { cancelled: true };
    }
    // 시행 수는 서로 다른 조합 수: 2차(실데이터) 스크리닝이 1차와 같은 조합을 다시 평가한 경우는 세지 않는다
    const trialsOf = (sc) => (sc ? (sc.trials ?? sc.evaluated) : 0);
    const totalScreened = trialsOf(screen) + trialsOf(screenReal);
    // 시행 간 샤프 분산(두 스크리닝 병합, 연환산) — DSR 의 SR0 = √V[SR_n] × 기대최대 z 에 사용
    const mergeSr = (a, b) => {
      if (!b || !b.n) return a;
      if (!a || !a.n) return b;
      const n = a.n + b.n, d = b.mean - a.mean;
      return { n, mean: a.mean + d * b.n / n, m2: a.m2 + b.m2 + d * d * a.n * b.n / n };
    };
    const srAll = mergeSr(screen.srStats, screenReal && screenReal.srStats);
    const trialSrVarAnn = srAll && srAll.n >= 3 ? srAll.m2 / (srAll.n - 1) : null;

    const cand = new Map();
    const addCands = (sc, keys) => Object.values(sc.lists).forEach(list => list.forEach(it => {
      const alloc = {};
      it.alloc.forEach(([a, w]) => { alloc[keys[a]] = w; });
      cand.set(Object.entries(alloc).sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, w]) => `${k}:${w}`).join('|'), alloc);
    }));
    addCands(screen, valid);
    if (screenReal) addCands(screenReal, realKeys);
    const bench = BacktestRunner.benchmarkKRW(ctx, s, trainE);
    let proxyUsd = null;
    let ffObsCount = 0;
    if (FactorData.available()) {
      for (let i = s + 1; i <= trainE; i++) if (FactorData.hasFF6(dates[i])) ffObsCount++;
    }
    if (!FactorData.available() || ffObsCount < 60) {
      proxyUsd = {};
      ['SPY', 'IWM', 'SCHD'].forEach(k => { const r = BacktestRunner.usdTR(ctx, k, s, trainE); if (r) proxyUsd[k] = r; });
    }
    const trainMonths = Math.max(1, Math.round(QuantUtils.daysBetween(dates[s], dates[trainE]) / 30.44));
    const evaluatedReal = [];
    let c = 0;
    for (const alloc of cand.values()) {
      await QuantUtils.yieldToEventLoop();
      if (cancelled()) return { cancelled: true };
      const spec = { key: 'opt:' + JSON.stringify(alloc), name: 'opt', allocations: alloc, rebalanceFreq, isMix: true };
      const sim = PortfolioSimulator.run(spec, ctx, config, s, trainE);
      const res = BacktestRunner.analyzeSim(spec, sim, ctx, s, trainE, trainMonths, { bench, proxyUsd, skipRolling: true, mcIterations: 4000, skipFanChart: true, config });
      evaluatedReal.push(res);
      c++;
      report(0.3 + 0.6 * c / cand.size, `실제 엔진 재채점 ${c}/${cand.size}`);
    }
    if (evaluatedReal.length === 0) return { error: '후보 조합을 만들지 못했습니다.' };
    // 모델 추정 백필 비중이 기준 이상인 조합은 실데이터 조합이 하나라도 있으면 챔피언 선발에서 제외(점수·순위 분리 원칙)
    const rankPool = evaluatedReal.filter(r => r.rankEligible);
    const pickPool = rankPool.length ? rankPool : evaluatedReal;
    const modelExcluded = rankPool.length ? evaluatedReal.length - rankPool.length : 0;
    const modelFallback = rankPool.length === 0;
    const pick = (fn) => pickPool.reduce((best, r) => (best === null || fn(r, best) ? r : best), null);
    const champs = {
      bestScore: pick((a, b) => a.score > b.score),
      maxSharpe: pick((a, b) => a.sharpe > b.sharpe),
      minMDD: pick((a, b) => Math.abs(a.twrMdd) < Math.abs(b.twrMdd)),
      maxReturn: pick((a, b) => isDCA ? a.annualizedXIRR > b.annualizedXIRR : a.twrCagr > b.twrCagr)
    };

    const teBench = hasTest ? BacktestRunner.benchmarkKRW(ctx, trainE, e) : null;
    const teMonths = hasTest ? Math.max(1, Math.round(QuantUtils.daysBetween(dates[trainE], dates[e]) / 30.44)) : 0;
    const out = {};
    for (const [name, r] of Object.entries(champs)) {
      if (cancelled()) return { cancelled: true };
      let test = null;
      if (hasTest) {
        const teSpec = { key: 'oos:' + name, name, allocations: r.allocations, rebalanceFreq, isMix: true };
        const teSim = PortfolioSimulator.run(teSpec, ctx, config, trainE, e);
        const teRes = BacktestRunner.analyzeSim(teSpec, teSim, ctx, trainE, e, teMonths, {
          bench: teBench, skipFF: true, skipRolling: true, skipMC: true, skipFanChart: true, config
        });
        test = {
          cagr: teRes.twrCagr,
          xirr: teRes.annualizedXIRR,
          mdd: Math.abs(teRes.twrMdd),
          sharpe: teRes.sharpe,
          sortino: teRes.sortino
        };
      }
      let synthShare = 0;
      Object.entries(r.allocations).forEach(([k, v]) => { synthShare += (v / 100) * synthOverlap(k, s, trainE); });
      // 상관된 시행의 유효 시행 수 근사: √N (최소 10) — 단, 실제 시행 수를 넘을 수 없고 시행이 1개면 다중검정 보정 없음
      const nEff = totalScreened <= 1 ? 1 : Math.min(totalScreened, Math.max(10, Math.round(Math.sqrt(totalScreened))));
      const nObs = Math.max(30, r.nRetObs || (trainE - s));
      const srD = r.sharpe / Math.sqrt(ctx.ppy);
      const skew = isFinite(r.excessSkew) ? r.excessSkew : 0;
      const kurt = isFinite(r.excessKurt) ? Math.max(1, r.excessKurt) : 3;
      const seSrD = Math.sqrt(Math.max(1e-12, (1 - skew * srD + ((kurt - 1) / 4) * srD * srD) / Math.max(1, nObs - 1)));
      const GAMMA = 0.5772156649;
      const z1 = QuantUtils.invNormalCDF(1 - 1 / nEff);
      const z2 = QuantUtils.invNormalCDF(1 - 1 / (Math.E * nEff));
      // Bailey & López de Prado(2014): SR0 = √V[{SR_n}] · ((1−γ)Z⁻¹[1−1/N] + γZ⁻¹[1−1/(Ne)])
      // V 는 실제 스크리닝 시행들의 샤프 분산(일간 환산). 시행 통계가 없으면 귀무가설 단일 시행 분산 1/(T−1)로 대체
      const trialSdD = trialSrVarAnn !== null && trialSrVarAnn > 0 ? Math.sqrt(trialSrVarAnn / ctx.ppy) : 1 / Math.sqrt(Math.max(1, nObs - 1));
      const sr0D = nEff <= 1 ? 0 : ((1 - GAMMA) * z1 + GAMMA * z2) * trialSdD;
      const dsrProb = QuantUtils.normalCDF((srD - sr0D) / seSrD) * 100;
      const oosDegraded = this.isOosDegraded(r.sharpe, r.twrCagr, test);
      out[name] = {
        allocations: r.allocations, score: r.score, xirr: r.annualizedXIRR, cagr: r.twrCagr, mdd: Math.abs(r.twrMdd),
        sharpe: r.sharpe, sortino: r.sortino, test, synthShare, dsrProb, nEff, oosDegraded,
        // DSR 은 '샤프 최대' 선발에 대한 다중검정 보정 — 다른 기준(점수·MDD·수익) 선발에는 참고값
        dsrBasis: name === 'maxSharpe' ? 'sharpe_selection' : 'reference',
        dsrTrialSd: trialSrVarAnn !== null ? Math.sqrt(Math.max(0, trialSrVarAnn)) : null,
        modelShare: r.factorSynthRatio || 0, rankEligible: !!r.rankEligible
      };
    }
    report(1, '완료');
    return {
      champions: out, totalEvaluated: totalScreened, realEvaluated: evaluatedReal.length, validCount: valid.length,
      modelExcluded, modelFallback, staticExcluded,
      trainRange: [dates[s], dates[trainE]], testRange: hasTest ? [dates[trainE], dates[e]] : null, isDCA
    };
  }
}

/* ----------------------------------------------------------------------------
 * S&P 500 + 나스닥 100 시장 상태 점수 엔진 (과열·조정 상태와 하락 위험을 표시 — 수익 예측이나 투입 신호가 아님)
 *  - 1986년 이후 4개 시대 보편 검증 기반 5개 축(이평선·변동성충격·RSI/볼린저·낙폭/사이클·동조성)
 * -------------------------------------------------------------------------- */
class MarketTimingEngine {
  static _liveVolCache = new Map();

  static TIERS = [
    // C1: 등급 이름은 '추천/비추천' 같은 행동 지시가 아니라 지표 상태(국면)만 나타낸다.
    // 행동 문구(actionIfSupported)는 겹침 보정 검정(Holm 보정)에서 해당 등급이 방향대로 유의할 때만 보여주고, 아니면 guidanceFor() 의 중립 문구를 쓴다.
    // 분할 횟수·기간은 등급 성과 검정이 아니라 '일시 vs 분할' 비교(splitAnalysis)로 따로 판정하므로 여기서 처방하지 않는다
    // (표본 내에서 3·6개월 분할은 어느 등급에서도 일시 투입보다 유의하게 낫지 않았고, 조정·평상 국면(3·6개월)과 공포·급락 국면(6개월)에서는 유의하게 불리했다).
    { key: 'strong_buy', min: 72, rangeLabel: '72~100', label: '공포·급락 국면', badge: '🟢 공포·급락 국면', state: '변동성 급등과 큰 낙폭이 겹친 공포·급락 국면', actionIfSupported: '1년 창 겹침과 다중검정을 보정해도 이후 1년 성과가 나머지 기간보다 유의하게 높았던 국면이라, 미리 정한 한도 안에서 증액을 검토할 근거가 있습니다. 나눠 넣을지는 아래 일시·분할 비교를 함께 보세요', tone: 'emerald' },
    { key: 'buy',        min: 60, rangeLabel: '60~72',  label: '조정·눌림목 국면', badge: '🔵 조정·눌림목 국면', state: '장기 추세선 부근의 조정·눌림목 국면', actionIfSupported: '1년 창 겹침과 다중검정을 보정해도 이후 1년 성과가 나머지 기간보다 유의하게 높았던 국면이라, 신규 자금 투입을 미루지 않을 근거가 있습니다. 나눠 넣을지는 아래 일시·분할 비교를 함께 보세요', tone: 'cyan' },
    { key: 'neutral',    min: 47, rangeLabel: '47~60',  label: '평상 국면 (중립)', badge: '⚪ 평상 국면 (중립)', state: '뚜렷한 과열·공포 신호가 없는 평상 국면', actionIfSupported: '정기 적립을 기준선으로 유지하는 구간입니다', tone: 'slate' },
    { key: 'caution',    min: 35, rangeLabel: '35~47',  label: '과열·약세 진행 국면', badge: '🟠 과열·약세 진행 국면', state: '과열 또는 약세가 진행 중인 국면', actionIfSupported: '1년 창 겹침과 다중검정을 보정해도 이후 1년 성과가 나머지 기간보다 유의하게 낮았던 국면입니다. 다만 성과가 낮았다는 것과 대기·분할이 즉시 투입보다 나았다는 것은 다른 문제이니, 아래 대기·분할 비교의 95% 구간으로 판단하세요', tone: 'amber' },
    { key: 'avoid',      min: 0,  rangeLabel: '0~35',   label: '극단 과열·구조적 약세 국면', badge: '🔴 극단 과열·구조적 약세 국면', state: '극단 과열 또는 구조적 약세 국면', actionIfSupported: '1년 창 겹침과 다중검정을 보정해도 이후 1년 성과가 나머지 기간보다 유의하게 낮았던 국면입니다. 다만 성과가 낮았다는 것과 대기·분할이 즉시 투입보다 나았다는 것은 다른 문제이니, 아래 대기·분할 비교의 95% 구간으로 판단하세요', tone: 'rose' }
  ].map(t => ({ ...t, action: t.state }));

  /**
   * 오늘의 상태 설명. 등급은 점수 구간일 뿐이라 같은 등급 안에도 다른 상황이 섞여 있다
   * (표본에서 '조정·눌림목' 날의 1/3 은 적어도 한 지수가 200일선 아래였고, '평상' 날의 절반 이상은 과열 지표가 하나 이상 켜져 있었으며,
   *  '공포·급락' 날의 약 1/3 은 52주 고점 대비 평균 낙폭이 15% 보다 얕았다)
   * → 고정 문구 대신 그날의 추세·과열·변동성 판정으로 고른다.
   */
  static DEEP_DD = -15;

  static stateTextFor(cur) {
    const t = cur.tier;
    if (t.key === 'strong_buy') {
      // '변동성 급등'·'큰 낙폭'은 화면 지표 판정과 같은 기준(충격비율 1.45배·조정 동반 / 평균 낙폭 −15%)을 채울 때만 쓴다
      if (!(cur.volShock ?? cur.isCapitulation)) return '낙폭과 과매도가 겹친 급락 국면(변동성 급등은 뚜렷하지 않음)';
      return cur.dd252 > this.DEEP_DD ? `변동성이 급등한 급락 국면(52주 고점 대비 평균 낙폭은 ${cur.dd252.toFixed(1)}%로 아직 크지 않음)` : t.state;
    }
    if (t.key === 'neutral') {
      if (cur.isStructuralBear) return '약세 추세 신호가 남아 있지만 점수는 중립 범위인 국면';
      return cur.isOverheated ? '과열 지표가 일부 켜져 있지만 점수는 중립 범위인 국면' : t.state;
    }
    if (t.key === 'buy') {
      const trend = cur.above200Cnt === 2 ? '상승 추세(두 지수 모두 200일선 위) 속' : cur.above200Cnt === 1 ? '한 지수만 200일선 위에 있는' : '두 지수 모두 200일선 아래로 내려온';
      return `${trend} 조정·눌림목 국면`;
    }
    // 완충(±2점) 때문에 점수가 47점을 막 넘었어도 등급은 남아 있을 수 있어, 점수로 정하는 reasonCode 대신 과열 판정을 직접 본다
    const hot = cur.isOverheated ?? cur.reasonCode === 'overheated';
    // 둘 다 꺼져 있는 날(이 두 등급의 약 2%)을 '과열 또는 약세'라고 부르지 않는다
    const none = '점수는 낮지만 뚜렷한 과열·약세 신호는 없는 국면';
    if (t.key === 'caution') return hot ? '과열이 진행 중인 국면' : cur.isStructuralBear ? '약세가 진행 중인 국면' : none;
    if (t.key === 'avoid') return hot ? '과열이 극단에 이른 국면' : cur.isStructuralBear ? '구조적 약세가 진행 중인 국면' : none;
    return t.state;
  }

  /**
   * 점수 변화의 의미는 같은 기간 지수가 올랐는지 내렸는지에 따라 정반대다 (점수 하락 = 반등으로 안정화 / 과열 심화 / 약세 강화)
   * → 점수 방향만으로 '공포 심화'·'안정화'를 붙이지 않고 5거래일 지수 등락(idx5d, %)과 추세 상태를 함께 본다.
   */
  static trendFor(delta5d, idx5d, cur) {
    if (delta5d === null || delta5d === undefined) return { dir: 'flat', label: '추세 데이터 부족', tone: 'slate' };
    // ±0.5% 안쪽은 오르내림으로 보지 않는다 (0.3% 오른 것을 '반등'이라고 부르지 않도록)
    const down = idx5d <= -0.5, up = idx5d >= 0.5;
    if (delta5d >= 4) {
      if (cur.tier.key === 'strong_buy' && down) return { dir: 'up', label: '공포 심화 중', tone: 'emerald' };
      // 완충으로 과열 등급이 유지되는 47~49점도 과열 쪽 설명을 쓴다 (등급은 '과열'인데 '조정 진행 중'이 되지 않도록)
      if (down && cur.isOverheated && ['caution', 'avoid'].includes(cur.tier.key)) return { dir: 'up', label: '과열 완화 중', tone: 'cyan' };
      if (down && cur.score >= 47) return { dir: 'up', label: '조정 진행 중', tone: 'cyan' };
      if (down && cur.isOverheated) return { dir: 'up', label: '과열 완화 중', tone: 'cyan' };
      return { dir: 'up', label: '점수 상승 중', tone: 'cyan' };
    }
    if (delta5d <= -4) {
      if (down) return cur.isStructuralBear || cur.bearW >= 0.25 ? { dir: 'down', label: '약세 신호 강화 중', tone: 'amber' } : { dir: 'down', label: '점수 하락 중', tone: 'slate' };
      if (cur.score >= 60) return { dir: 'down', label: up ? '반등으로 안정화 중' : '공포·조정 신호 완화 중', tone: 'cyan' };
      if (cur.score >= 47) return { dir: 'down', label: up ? '반등으로 점수 하락 중' : '점수 하락 중', tone: 'slate' };
      return cur.isOverheated ? { dir: 'down', label: '과열 심화 중', tone: 'amber' } : { dir: 'down', label: '점수 하락 중', tone: 'amber' };
    }
    return { dir: 'flat', label: '점수 보합', tone: 'slate' };
  }

  /** 47점 미만은 원인이 정반대인 두 상황을 한 점수대로 묶는다 → 이후 성과를 원인별로 따로 집계한다 */
  static CAUSES = [
    { key: 'overheated', label: '과열형', desc: '200일선 위 이격 10%·12개월 상승 30% 초과 또는 일·주간 RSI 과열', tone: 'amber' },
    { key: 'bear_knife', label: '약세형', desc: '두 지수가 200일선을 밑돌거나 데드크로스인 하락 추세', tone: 'rose' }
  ];

  /** 매월 적립금을 점수로 조절하는 규칙 (deposit: 이번 달 입금, cash: 이번 달 입금을 포함해 쌓인 현금 → 이번 달 투입액) */
  static CONTRIBUTION_RULES = [
    { key: 'wait_low', label: '47점 미만이면 보류, 47점 이상이면 쌓인 현금까지 전액 투입', invest: (score, deposit, cash) => (score < 47 ? 0 : cash) },
    { key: 'reserve_fear', label: '매월 20%를 예비금으로 떼어 두고 72점 이상일 때 전액 투입', invest: (score, deposit, cash) => (score >= 72 ? cash : 0.8 * deposit) },
    { key: 'reserve_dip', label: '매월 20%를 예비금으로 떼어 두고 60점 이상일 때 전액 투입', invest: (score, deposit, cash) => (score >= 60 ? cash : 0.8 * deposit) }
  ];

  /**
   * 월 적립 조절 규칙 vs 매월 전액 투입 — 같은 예산(매월 첫 거래일 1), 신호는 전 거래일 종가 점수, 남은 현금은 당시 미국 단기금리.
   * 시작 월을 한 달씩 옮긴 10년(2,520거래일) 창마다 마지막 날 자산(현금 포함) 차이(%)를 구한다. 창이 겹치므로 독립 표본은 span/10년 개뿐이다.
   */
  static contributionRules({ dates, scores, spTR, ndxTR, cashIdx, from = 260, horizon = 2520 }) {
    const N = dates.length, months = [];
    for (let i = from + 1; i < N; i++) if (dates[i].substring(0, 7) !== dates[i - 1].substring(0, 7)) months.push(i);
    const starts = months.filter(i => i + horizon < N);
    if (starts.length < 24) return null;
    const finalOf = (k0, end, invest) => {
      let uS = 0, uN = 0, cash = 0, ci = 0;
      for (let k = k0; k < months.length && months[k] <= end; k++) {
        const i = months[k];
        if (cash > 0) cash *= cashIdx[i] / cashIdx[ci];
        ci = i;
        cash += 1;
        const amt = invest ? Math.min(cash, Math.max(0, invest(scores[i - 1], 1, cash))) : cash;
        uS += 0.5 * amt / spTR[i];
        uN += 0.5 * amt / ndxTR[i];
        cash -= amt;
      }
      return uS * spTR[end] + uN * ndxTR[end] + (cash > 0 ? cash * cashIdx[end] / cashIdx[ci] : 0);
    };
    const plain = starts.map((i, k) => finalOf(k, i + horizon, null));
    const plainFull = finalOf(0, N - 1, null);
    const q = (a, p) => { const x = (a.length - 1) * p, lo = Math.floor(x); return a[lo] + (a[Math.min(a.length - 1, lo + 1)] - a[lo]) * (x - lo); };
    return {
      horizonYears: Math.round(horizon / 252), windows: starts.length, independent: (N - 1 - months[0]) / horizon,
      from: dates[months[0]], to: dates[N - 1], cashBasis: 'us_short_rate',
      rules: this.CONTRIBUTION_RULES.map(r => {
        const v = starts.map((i, k) => (finalOf(k, i + horizon, r.invest) / plain[k] - 1) * 100).sort((a, b) => a - b);
        return {
          key: r.key, label: r.label, mean: v.reduce((a, b) => a + b, 0) / v.length, median: q(v, 0.5), min: v[0], max: v[v.length - 1],
          winPct: v.filter(x => x > 0).length / v.length * 100, full: (finalOf(0, N - 1, r.invest) / plainFull - 1) * 100
        };
      })
    };
  }

  static RISK_LEVELS = [
    { key: 'very_low', label: '매우 낮음', tone: 'emerald' },
    { key: 'low', label: '낮음', tone: 'cyan' },
    { key: 'mid', label: '보통', tone: 'slate' },
    { key: 'high', label: '높음', tone: 'amber' },
    { key: 'very_high', label: '매우 높음', tone: 'rose' }
  ];

  /**
   * 3개월 하락 위험 눈금 — 상태 점수는 앞으로의 수익도 위험도 가리키지 못하지만, 지금의 변동성 수준은 앞으로 3개월의 변동성을 꽤 잘 가리킨다.
   * 양대 지수 EWMA 21일 변동성 평균(rv)이 '그날까지의 과거' 중 몇 번째인지(확장 백분위, 미래 정보 없음)를 5단계로 나누고,
   * 단계별로 이후 63거래일 안에 진입가(50:50 총수익)보다 10% 이상 내려간 적이 있는 날의 비율을 집계한다.
   * 비율·95% 구간·나머지 기간과의 차이는 등급 검정과 같은 격자·Hansen–Hodrick 방법(겹침 62시차), 5개 동시 검정 Holm 보정.
   */
  static riskOutlook({ dates, spTR, ndxTR, rv, from = 260, warmup = 756, horizon = 63, drop = -10 }) {
    const N = dates.length, lo = from + warmup, hi = N - 1 - horizon, nL = this.RISK_LEVELS.length;
    if (hi - lo < horizon * 40) return null;
    const pct = new Float64Array(N).fill(NaN), level = new Int8Array(N).fill(-1), sorted = [];
    for (let i = from; i < N; i++) {
      let a = 0, b = sorted.length;
      while (a < b) { const m = (a + b) >> 1; if (sorted[m] <= rv[i]) a = m + 1; else b = m; }
      sorted.splice(a, 0, rv[i]);
      if (i < lo) continue;
      pct[i] = (a + 1) / sorted.length * 100;
      level[i] = Math.min(nL - 1, Math.ceil(pct[i] / (100 / nL)) - 1);
    }
    const r2 = new Float64Array(N + 1);
    for (let i = 1; i < N; i++) { const r = 0.5 * (spTR[i] / spTR[i - 1] + ndxTR[i] / ndxTR[i - 1]) - 1; r2[i + 1] = r2[i] + r * r; }
    const worst = new Float64Array(N).fill(NaN), hit = new Float64Array(N).fill(NaN), fVol = new Float64Array(N).fill(NaN), fRet = new Float64Array(N).fill(NaN);
    const at = (i, k) => 50 * (spTR[k] / spTR[i] + ndxTR[k] / ndxTR[i]) - 100;
    for (let i = lo; i <= hi; i++) {
      let mn = 0;
      for (let k = i + 1; k <= i + horizon; k++) { const v = at(i, k); if (v < mn) mn = v; }
      worst[i] = mn; hit[i] = mn <= drop ? 100 : 0; fRet[i] = at(i, i + horizon);
      fVol[i] = Math.sqrt((r2[i + horizon + 1] - r2[i + 1]) / horizon * GLOBAL_QUANT_CONFIG.TRADING_DAYS) * 100;
    }
    const ev = this.tierEvidence(hit, level, nL, lo, hi, horizon);
    const tested = ev.filter(x => x.test);
    QuantUtils.holmAdjust(tested.map(x => x.test.p)).forEach((p, j) => { tested[j].test.pAdj = p; });
    const days = (k, f) => { const a = []; for (let i = lo; i <= hi; i++) if ((k < 0 || level[i] === k) && f(i)) a.push(i); return a; };
    const mean = (idx, y) => (idx.length ? idx.reduce((x, i) => x + y[i], 0) / idx.length : null);
    const p10 = (idx) => { if (!idx.length) return null; const a = idx.map(i => worst[i]).sort((x, y) => x - y); return a[Math.floor((a.length - 1) * 0.1)]; };
    const isH1 = (i) => dates[i] < '2006-01-01', any = () => true;
    const allIdx = days(-1, any);
    const levels = this.RISK_LEVELS.map((L, k) => {
      const d = days(k, any);
      return {
        ...L, days: d.length, dropPct: ev[k].mean, ci: ev[k].ci ? [Math.max(0, ev[k].ci[0]), Math.min(100, ev[k].ci[1])] : null, nEff: Math.round(ev[k].nEff),
        vsRest: ev[k].test, volAfter: mean(d, fVol), worstAvg: mean(d, worst), worstP10: p10(d), retAfter: mean(d, fRet),
        half1: mean(days(k, isH1), hit), half2: mean(days(k, i => !isH1(i)), hit)
      };
    });
    // 겹치지 않는 63거래일 격자 표본의 스피어만 상관(시작 위상 63개 평균)과 Fisher z(1.06 보정) 95% 구간
    const rho = (y) => {
      let s = 0, c = 0, n = 0;
      for (let ph = 0; ph < horizon; ph++) {
        const xs = [], ys = [];
        for (let i = lo + ph; i <= hi; i += horizon) { xs.push(rv[i]); ys.push(y[i]); }
        const r = QuantUtils.spearman(xs, ys);
        if (isFinite(r)) { s += r; n += xs.length; c++; }
      }
      if (!c) return null;
      const r = s / c, z = Math.atanh(Math.max(-0.999999, Math.min(0.999999, r))), se = Math.sqrt(1.06 / Math.max(1, n / c - 3));
      return { rho: r, lo: Math.tanh(z - 1.959964 * se), hi: Math.tanh(z + 1.959964 * se), n: Math.round(n / c) };
    };
    const last = N - 1;
    return {
      horizonDays: horizon, dropThreshold: drop, from: dates[lo], to: dates[hi], levels,
      all: { days: allIdx.length, dropPct: mean(allIdx, hit), volAfter: mean(allIdx, fVol) },
      ic: { vol: rho(fVol), drop: rho(worst.map(v => -v)), ret: rho(fRet) },
      current: { vol: rv[last], pct: pct[last], level: level[last] }
    };
  }

  /** 현재 등급의 행동 문구를 겹침 보정 판정 수준에 맞춰 결정 (C1) */
  static guidanceFor(tier, stat, stateText = tier.state) {
    const lv = stat?.evidence?.level || 'insufficient';
    if (tier.key === 'neutral') return { level: 'baseline', text: `${stateText} — ${tier.actionIfSupported}` };
    if (lv === 'significant') return { level: lv, text: `${stateText} — ${tier.actionIfSupported}` };
    if (lv === 'reversed') return { level: lv, text: `${stateText} — 1년 창 겹침과 다중검정을 보정해도 이후 성과가 기대와 반대 방향으로 유의했습니다. 이 등급을 투입 신호로 쓰지 마세요.` };
    if (lv === 'insufficient') return { level: lv, text: `${stateText} — 1년 창 겹침을 보정한 독립 환산 표본이 약 ${stat?.nonOverlapN ?? 0}개뿐이라 이후 성과를 판정할 수 없습니다. 점수만 보고 투입 시점이나 금액을 바꾸지 마세요.` };
    return { level: lv, text: `${stateText} — 1년 창 겹침과 다중검정을 보정하면 이 국면 이후 1년 성과는 나머지 기간과 통계적으로 구분되지 않았습니다. 점수만 보고 투입 시점이나 금액을 바꾸기보다, 미리 정한 투입 계획을 그대로 유지하는 편이 현재 근거에 맞습니다.` };
  }

  /**
   * 불규칙 간격 시행(idxs: 거래일 위치, 오름차순)의 평균과 95% 구간 — 위치 차이가 L 이하인 시행끼리는 수익 창이 겹치므로
   * Hansen–Hodrick(균등 가중) 장기분산을 쓰고, 음수가 나오면 Newey–West(바틀렛, 2L)로 대체한다.
   */
  static overlapMeanCI(vals, idxs, L) {
    const n = vals.length;
    if (n < 3) return null;
    const m = vals.reduce((a, b) => a + b, 0) / n;
    const u = vals.map(v => v - m);
    let s0 = 0;
    for (const x of u) s0 += x * x;
    const longVar = (bartlett) => {
      const span = bartlett ? 2 * L : L;
      let s = s0;
      for (let a = 0; a < n; a++) {
        for (let b = a + 1; b < n && idxs[b] - idxs[a] <= span; b++) {
          const w = bartlett ? 1 - (idxs[b] - idxs[a]) / (span + 1) : 1;
          s += 2 * w * u[a] * u[b];
        }
      }
      return s;
    };
    let v = longVar(false), kernel = 'hansen_hodrick';
    if (!(v > 0)) { v = longVar(true); kernel = 'newey_west'; }
    if (!(v > 0) || !(s0 > 0)) return null;
    const nEff = Math.min(n, n * s0 / v);
    const se = Math.sqrt(v) / n;
    if (nEff < 2) return { mean: m, se, nEff, lo: null, hi: null, kernel };
    const tq = QuantUtils.studentTQuantile(0.975, nEff - 1);
    return { mean: m, se, nEff, lo: m - tq * se, hi: m + tq * se, kernel };
  }

  /**
   * 등급별 향후 h거래일 수익의 겹침 보정 검정
   *  y[i]: i일 기준 향후 h거래일 수익(%), g[i]: i일 등급 번호(0..nTiers−1, 음수면 제외), [lo, hi]: 표본 구간
   *  - 점 추정: h거래일 고정 격자(시작 위상 h개)마다 등급 평균을 구해 위상 평균한 값.
   *    '신호 첫날부터 h일 잠금'식 탐욕 표집은 경계선을 처음 스친 날이 이후 1년을 독점해(길이 편향)
   *    수년짜리 국면과 하루짜리 스파이크가 같은 1표가 되므로 쓰지 않는다.
   *  - 검정: 같은 가중치를 곱한 잔차열에 Hansen–Hodrick HAC(겹침 h−1 시차, 균등 가중) 분산 → 등급 − 나머지 차이의 t 검정.
   *    HH 분산이 0 이하로 나오면 Newey–West(바틀렛, 2h 시차)로 대체. 자유도는 HAC 분산에서 역산한
   *    독립 환산 표본 수(nEff = 가중분산 / HAC 분산)로 Welch–Satterthwaite 근사.
   */
  static tierEvidence(y, g, nTiers, lo, hi, h = 252) {
    const N = Math.max(0, hi - lo + 1);
    const cnt = new Float64Array(h * nTiers), phaseTot = new Float64Array(h);
    const ok = (i) => isFinite(y[i]) && g[i] >= 0;
    for (let i = lo; i <= hi; i++) {
      if (!ok(i)) continue;
      const ph = (i - lo) % h;
      cnt[ph * nTiers + g[i]]++;
      phaseTot[ph]++;
    }
    const varOf = (kernel, L, arrs) => arrs.map(u => QuantUtils.hacVariance(u, L, kernel));
    const out = [];
    for (let k = 0; k < nTiers; k++) {
      let P1 = 0, P0 = 0;
      for (let ph = 0; ph < h; ph++) {
        const c1 = cnt[ph * nTiers + k];
        if (c1 > 0) P1++;
        if (phaseTot[ph] - c1 > 0) P0++;
      }
      const w1 = new Float64Array(N), w0 = new Float64Array(N);
      let m1 = 0, m0 = 0, pos1 = 0, pos0 = 0, nDays = 0, nRest = 0;
      for (let i = lo; i <= hi; i++) {
        if (!ok(i)) continue;
        const ph = (i - lo) % h, c1 = cnt[ph * nTiers + k], c0 = phaseTot[ph] - c1;
        if (g[i] === k) {
          const w = 1 / (P1 * c1);
          w1[i - lo] = w; m1 += w * y[i]; if (y[i] > 0) pos1 += w; nDays++;
        } else {
          const w = 1 / (P0 * c0);
          w0[i - lo] = w; m0 += w * y[i]; if (y[i] > 0) pos0 += w; nRest++;
        }
      }
      if (nDays === 0 || nRest === 0) {
        out.push({ nDays, nRest, mean: nDays ? m1 : null, rest: nRest ? m0 : null, nEff: 0, nEffRest: 0, ci: null, test: null, win: nDays ? pos1 * 100 : null, phaseN: nDays / h });
        continue;
      }
      const u1 = new Float64Array(N), u0 = new Float64Array(N), ud = new Float64Array(N);
      let s1 = 0, s0 = 0;
      for (let j = 0; j < N; j++) {
        if (w1[j] > 0) { const e = y[j + lo] - m1; u1[j] = w1[j] * e; s1 += w1[j] * e * e; }
        else if (w0[j] > 0) { const e = y[j + lo] - m0; u0[j] = w0[j] * e; s0 += w0[j] * e * e; }
        ud[j] = u1[j] - u0[j];
      }
      let kernel = 'hansen_hodrick';
      let [v1, v0, vd] = varOf('uniform', h - 1, [u1, u0, ud]);
      if (!(v1 > 0 && v0 > 0 && vd > 0)) {
        kernel = 'newey_west';
        [v1, v0, vd] = varOf('bartlett', 2 * h, [u1, u0, ud]);
      }
      const nEff = v1 > 0 ? Math.min(nDays, s1 / v1) : 0;
      const nEffRest = v0 > 0 ? Math.min(nRest, s0 / v0) : 0;
      let ci = null, test = null;
      if (nEff >= 2 && v1 > 0) {
        const tq = QuantUtils.studentTQuantile(0.975, nEff - 1);
        ci = [m1 - tq * Math.sqrt(v1), m1 + tq * Math.sqrt(v1)];
      }
      if (nEff >= 2 && nEffRest >= 2 && vd > 0) {
        const diff = m1 - m0, se = Math.sqrt(vd);
        const df = Math.max(1, (v1 + v0) * (v1 + v0) / ((v1 * v1) / (nEff - 1) + (v0 * v0) / (nEffRest - 1)));
        const t = diff / se;
        const tq = QuantUtils.studentTQuantile(0.975, df);
        test = { diff, se, df, t, p: Math.min(1, 2 * (1 - QuantUtils.studentTCDF(Math.abs(t), df))), lo: diff - tq * se, hi: diff + tq * se, kernel };
      }
      out.push({ nDays, nRest, mean: m1, rest: m0, nEff, nEffRest, ci, test, win: pos1 * 100, restWin: pos0 * 100, phaseN: nDays / h, kernel });
    }
    return out;
  }

  static LANDMARKS = [
    ['1987-10-20', '블랙먼데이 급락'],
    ['2000-03-24', '닷컴버블 정점'],
    ['2002-10-09', '닷컴버블 바닥'],
    ['2008-10-10', '금융위기 리먼 패닉'],
    ['2009-03-09', '금융위기 바닥'],
    ['2018-12-24', '2018 연말 저점'],
    ['2020-03-23', '코로나 폭락 바닥'],
    ['2021-11-19', '2021 기술주 고점'],
    ['2022-10-14', '2022 하락장 바닥'],
    ['2024-08-05', '2024 엔캐리 쇼크'],
    ['2025-04-08', '2025 관세 급락']
  ];

  /** 등급 경계 완충(점): 경계를 이만큼 넘어서야 등급을 바꾼다. 점수가 경계 근처에서 흔들릴 때 등급이 며칠 만에 되돌아가는 일을 줄인다 */
  static TIER_BUFFER = 2;

  static tierWithBuffer(score, prev) {
    const T = this.TIERS, B = this.TIER_BUFFER;
    let k = prev ? T.findIndex(x => x.key === prev.key) : -1;
    if (k < 0) return this.tierOf(score);
    while (k > 0 && score >= T[k - 1].min + B) k--;
    while (k < T.length - 1 && score < T[k].min - B) k++;
    return T[k];
  }

  static tierOf(score) {
    for (let i = 0; i < this.TIERS.length; i++) {
      if (score >= this.TIERS[i].min) return this.TIERS[i];
    }
    return this.TIERS[this.TIERS.length - 1];
  }

  static calcIndexIndicators(P) {
    const n = P.length;
    const ret = new Float64Array(n);
    for (let i = 1; i < n; i++) ret[i] = P[i - 1] > 0 ? P[i] / P[i - 1] - 1 : 0;
    const sma = (w) => {
      const o = new Float64Array(n).fill(NaN);
      let s = 0;
      for (let i = 0; i < n; i++) {
        s += P[i];
        if (i >= w) s -= P[i - w];
        if (i >= w - 1) o[i] = s / w;
      }
      return o;
    };
    const sma20 = sma(20), sma50 = sma(50), sma200 = sma(200);
    const disp200 = new Float64Array(n).fill(NaN);
    const disp50 = new Float64Array(n).fill(NaN);
    const cross = new Float64Array(n).fill(NaN);
    const slope200 = new Float64Array(n).fill(NaN);
    const dd252 = new Float64Array(n).fill(NaN);
    const mom252 = new Float64Array(n).fill(NaN);
    const rv21 = new Float64Array(n).fill(NaN);
    const rv252 = new Float64Array(n).fill(NaN);
    const volRatio = new Float64Array(n).fill(NaN);
    const rsi14 = new Float64Array(n).fill(NaN);
    const rsiW14 = new Float64Array(n).fill(NaN);
    const boll20 = new Float64Array(n).fill(NaN);

    let g14 = 0, l14 = 0;
    for (let i = 1; i < n; i++) {
      const ch = P[i] - P[i - 1], g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
      if (i <= 14) {
        g14 += g; l14 += l;
        if (i === 14) { g14 /= 14; l14 /= 14; rsi14[i] = l14 === 0 ? 100 : 100 - 100 / (1 + g14 / l14); }
      } else {
        g14 = (g14 * 13 + g) / 14; l14 = (l14 * 13 + l) / 14;
        rsi14[i] = l14 === 0 ? 100 : 100 - 100 / (1 + g14 / l14);
      }
    }
    let gw = 0, lw = 0, cw = 0;
    for (let i = 5; i < n; i++) {
      const ch = P[i] - P[i - 5], g = ch > 0 ? ch : 0, l = ch < 0 ? -ch : 0;
      cw++;
      if (cw <= 70) {
        gw += g; lw += l;
        if (cw === 70) { gw /= 70; lw /= 70; rsiW14[i] = lw === 0 ? 100 : 100 - 100 / (1 + gw / lw); }
      } else {
        gw = (gw * 69 + g) / 70; lw = (lw * 69 + l) / 70;
        rsiW14[i] = lw === 0 ? 100 : 100 - 100 / (1 + gw / lw);
      }
    }
    const aS = 2 / 22, aL = 2 / 253;
    let vS = 0, vL = 0;
    for (let i = 0; i < n; i++) {
      if (i >= 251) {
        let hi = 0;
        for (let k = i - 251; k <= i; k++) if (P[k] > hi) hi = P[k];
        dd252[i] = hi > 0 ? (P[i] / hi - 1) * 100 : 0;
      }
      if (i >= 252 && P[i - 252] > 0) mom252[i] = (P[i] / P[i - 252] - 1) * 100;
      if (isFinite(sma200[i]) && sma200[i] > 0) {
        disp200[i] = (P[i] / sma200[i] - 1) * 100;
        if (isFinite(sma50[i])) cross[i] = (sma50[i] / sma200[i] - 1) * 100;
        if (i >= 220 && isFinite(sma200[i - 21]) && sma200[i - 21] > 0) slope200[i] = (sma200[i] / sma200[i - 21] - 1) * 100;
      }
      if (isFinite(sma50[i]) && sma50[i] > 0) disp50[i] = (P[i] / sma50[i] - 1) * 100;
      if (isFinite(sma20[i])) {
        let v20 = 0;
        for (let k = i - 19; k <= i; k++) v20 += (P[k] - sma20[i]) ** 2;
        const sd = Math.sqrt(v20 / 20);
        boll20[i] = sd > 0 ? (P[i] - sma20[i]) / (2 * sd) : 0;
      }
      if (i >= 1) {
        const r2 = ret[i] * ret[i];
        if (i <= 21) {
          vS += r2;
          if (i === 21) { vS /= 21; rv21[i] = Math.sqrt(Math.max(0, vS) * 252) * 100; }
        } else {
          vS = aS * r2 + (1 - aS) * vS;
          rv21[i] = Math.sqrt(Math.max(0, vS) * 252) * 100;
        }
        if (i <= 252) {
          vL += r2;
          if (i === 252) { vL /= 252; rv252[i] = Math.sqrt(Math.max(0, vL) * 252) * 100; }
        } else {
          vL = aL * r2 + (1 - aL) * vL;
          rv252[i] = Math.sqrt(Math.max(0, vL) * 252) * 100;
        }
        if (i >= 252) volRatio[i] = rv252[i] > 0 ? rv21[i] / rv252[i] : 1;
      }
    }
    return { sma20, sma50, sma200, disp200, disp50, cross, slope200, dd252, mom252, rv21, rv252, volRatio, rsi14, rsiW14, boll20 };
  }

  static scoreAt(i, S, Q, state = null) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const ramp = (x, lo, hi) => clamp((x - lo) / (hi - lo), 0, 1);
    const lerp = (a, b, w) => a + (b - a) * w;
    const pwl = (x, pts) => {
      if (x <= pts[0][0]) return pts[0][1];
      for (let k = 1; k < pts.length; k++) {
        if (x <= pts[k][0]) return pts[k - 1][1] + ((x - pts[k - 1][0]) / (pts[k][0] - pts[k - 1][0])) * (pts[k][1] - pts[k - 1][1]);
      }
      return pts[pts.length - 1][1];
    };

    const disp200 = 0.5 * (S.disp200[i] + Q.disp200[i]);
    const disp50 = 0.5 * (S.disp50[i] + Q.disp50[i]);
    const cross = 0.5 * (S.cross[i] + Q.cross[i]);
    const slope200 = 0.5 * (S.slope200[i] + Q.slope200[i]);
    const dd252 = 0.5 * (S.dd252[i] + Q.dd252[i]);
    const mom252 = 0.5 * (S.mom252[i] + Q.mom252[i]);
    const rv21 = 0.5 * (S.rv21[i] + Q.rv21[i]);
    const vRatio = 0.5 * (S.volRatio[i] + Q.volRatio[i]);
    const rsi14 = 0.5 * (S.rsi14[i] + Q.rsi14[i]);
    const rsiW = 0.5 * (S.rsiW14[i] + Q.rsiW14[i]);
    const boll = 0.5 * (S.boll20[i] + Q.boll20[i]);
    const above200Cnt = (S.disp200[i] > 0 ? 1 : 0) + (Q.disp200[i] > 0 ? 1 : 0);
    const rising200Cnt = (S.slope200[i] >= 0 ? 1 : 0) + (Q.slope200[i] >= 0 ? 1 : 0);
    const goldenCnt = (S.cross[i] > 0 ? 1 : 0) + (Q.cross[i] > 0 ? 1 : 0);

    // 연속 국면 가중치 [0, 1] (임계값 절벽 제거)
    const belowS = ramp(-S.disp200[i], -1.5, 3.5);
    const belowQ = ramp(-Q.disp200[i], -1.5, 3.5);
    const deadS = ramp(-S.cross[i], -0.8, 2.8);
    const deadQ = ramp(-Q.cross[i], -0.8, 2.8);
    const negSlope = ramp(-slope200, -0.10, 0.40);
    const negCross = ramp(-cross, 0.2, 3.5);
    const rawBearW = Math.max(belowS * belowQ * Math.max(negSlope, negCross), deadS * deadQ * ramp(-slope200, 0.0, 0.40));
    let bearW = rawBearW;
    if (state) {
      bearW = (state.bearW === null || state.bearW === undefined) ? rawBearW : (0.25 * rawBearW + 0.75 * state.bearW);
      state.bearW = bearW;
    }

    const stressW = Math.max(ramp(-dd252, 4, 11), ramp(-disp50, 1, 5.5), ramp(50 - rsi14, 0, 12));
    const capVol = ramp(vRatio, 1.30, 1.70) * stressW;
    const capDeep = ramp(40.5 - rsiW, 0, 6.5) * ramp(-dd252, 16, 24) * ramp(rv21, 20, 26);
    const capExtremeDD = ramp(-dd252, 23, 31) * ramp(42 - rsiW, 0, 6.0) * ramp(rv21, 21, 27);
    const capW = Math.max(capVol, capDeep, capExtremeDD);
    const knifeW = clamp(bearW * (1 - capW), 0, 1);

    // P1 (25%): 200일·50일 이동평균선 이격 및 추세 위치
    const p1Bull = pwl(disp200, [[-30, 82], [-16, 68], [-5, 75], [0, 77], [4, 72], [13, 56], [19, 26], [28, 5]]);
    const p1Knife = pwl(disp200, [[-35, 42], [-16, 26], [-5, 24], [0, 38], [6, 48]]);
    const p1Cap = pwl(disp200, [[-32, 88], [-16, 76], [-5, 70], [0, 76], [8, 60]]);
    const p1Base = lerp(p1Bull, lerp(p1Knife, p1Cap, capW), bearW);
    const sma50Adj = pwl(disp50, [[-8, 10], [0, 0], [8.5, -10]]);
    const effSma50Adj = sma50Adj > 0 ? sma50Adj * (1 - knifeW) : sma50Adj;
    const rawP1 = clamp(p1Base + effSma50Adj, 0, 100);

    // P2 (20%): VIX·VXN 공포충격 (EWMA 21일/252일 실현변동성 비율)
    const lowVolBase = pwl(rv21, [[9.5, 34], [14, 48]]);
    const shockBoost = pwl(vRatio, [[1.08, 0], [1.45, 19], [1.85, 44]]) * (0.20 + 0.80 * stressW);
    const p2Normal = clamp(pwl(vRatio, [[0.62, lowVolBase], [0.76, 54], [1.08, 55]]) + shockBoost, 8, 98);
    const p2Knife = pwl(vRatio, [[0.62, 24], [1.10, 24], [1.40, 46], [1.75, 92]]);
    const dualVolBonus = 6 * ramp(Math.min(S.volRatio[i], Q.volRatio[i]), 1.38, 1.62) * stressW;
    const rawP2 = clamp(lerp(p2Normal, p2Knife, knifeW) + dualVolBonus, 0, 100);

    // P3 (20%): 일·주간 RSI & 20일 볼린저 밴드 (장기 주식 중앙 RSI 56 기준)
    const rawD = clamp(52 + (56 - rsi14) * 1.4, 8, 95);
    const rawW = clamp(52 + (56 - rsiW) * 1.6, 8, 95);
    const p3Boll = clamp(52 - boll * 26, 8, 95);
    const p3Daily = lerp(rawD, Math.min(rawD, 38), knifeW);
    const p3Weekly = lerp(rawW, Math.min(rawW, 36), knifeW);
    const rawP3 = 0.35 * p3Daily + 0.45 * p3Weekly + 0.20 * p3Boll;

    // P4 (20%): 52주 고점 대비 낙폭 & 12개월 상승 사이클
    const p4ddNormal = pwl(dd252, [[-35, 68], [-24, 64], [-14, 74], [-3, 62], [0, 48]]);
    const p4ddKnife = pwl(dd252, [[-35, 28], [-24, 26], [-14, 26], [-3, 34], [0, 40]]);
    const p4ddCap = pwl(dd252, [[-35, 88], [-24, 84], [-14, 78], [-3, 62], [0, 48]]);
    const p4dd = lerp(p4ddNormal, lerp(p4ddKnife, p4ddCap, capW), bearW);

    const p4momNormal = pwl(mom252, [[-25, 68], [-15, 70], [0, 68], [8, 76], [25, 52], [36, 20], [50, 8], [68, 4]]);
    const p4momKnife = pwl(mom252, [[-25, 28], [-15, 26], [0, 32], [10, 46], [22, 42], [36, 16], [68, 4]]);
    const p4momCap = pwl(mom252, [[-25, 84], [-15, 78], [0, 68], [8, 76], [25, 52], [36, 20], [68, 4]]);
    const p4mom = lerp(p4momNormal, lerp(p4momKnife, p4momCap, capW), bearW);
    const rawP4 = 0.50 * p4dd + 0.50 * p4mom;

    // P5 (15%): S&P 500 · 나스닥 100 동조성 및 구조적 추세 건전성
    const aboveCont = ramp(S.disp200[i], -2.5, 2.5) + ramp(Q.disp200[i], -2.5, 2.5);
    const riseCont = ramp(S.slope200[i], -0.30, 0.30) + ramp(Q.slope200[i], -0.30, 0.30);
    const goldCont = ramp(S.cross[i], -1.5, 1.5) + ramp(Q.cross[i], -1.5, 1.5);
    const upHealth = 54 + 10 * riseCont;
    const divHealth = 40 + 16 * (0.5 * riseCont + 0.5 * goldCont);
    const downHealth = lerp(lerp(54, 14, bearW), 76, capW);
    let rawP5 = aboveCont >= 1 ? lerp(divHealth, upHealth, aboveCont - 1) : lerp(downHealth, divHealth, aboveCont);
    rawP5 -= Math.max(0, disp200 - 12) * 2.6 * (aboveCont / 2);
    rawP5 -= Math.max(0, mom252 - 30) * 1.1 * (aboveCont / 2);
    rawP5 -= 10 * ramp(rsi14, 67, 75) * ramp(rsiW, 65, 72) * (aboveCont / 2);
    rawP5 = clamp(rawP5, 6, 92);

    // 인과적 축별 EMA 평활 (가중합 = 최종 점수 정합성 유지)
    let p1 = rawP1, p2 = rawP2, p3 = rawP3, p4 = rawP4, p5 = rawP5;
    if (state) {
      if (!state.pillars) state.pillars = [rawP1, rawP2, rawP3, rawP4, rawP5];
      else {
        const rawArr = [rawP1, rawP2, rawP3, rawP4, rawP5];
        for (let k = 0; k < 5; k++) state.pillars[k] = 0.40 * rawArr[k] + 0.60 * state.pillars[k];
      }
      [p1, p2, p3, p4, p5] = state.pillars;
    }

    const isStructuralBear = bearW >= 0.5;
    const isOverheated = disp200 > 10 || mom252 > 30 || (rsi14 > 65 && rsiW > 60);
    const volShock = vRatio >= 1.45 && (dd252 <= -4 || disp50 < 0 || rsi14 < 50);
    const isCapitulation = capW >= 0.5;
    const score = Math.round(clamp(0.25 * p1 + 0.20 * p2 + 0.20 * p3 + 0.20 * p4 + 0.15 * p5, 0, 100) * 10) / 10;
    // 상태(state)를 이어 가며 계산할 때는 어제 등급에서 출발해 완충을 적용한다 (과거 값만 쓰므로 미래 정보 없음)
    const tier = state ? this.tierWithBuffer(score, state.tier) : this.tierOf(score);
    if (state) state.tier = tier;
    let reasonCode = 'mixed_caution';
    if (score >= 72) reasonCode = isCapitulation ? 'panic_shock' : 'broad_dip';
    else if (score >= 60) reasonCode = 'healthy_pullback';
    else if (score >= 47) reasonCode = 'normal_uptrend';
    else if (isOverheated) reasonCode = 'overheated';
    else if (isStructuralBear) reasonCode = 'bear_knife';

    return {
      score,
      tier,
      pillars: [
        { key: 'ma', label: '① 이평선 이격·추세', weight: 0.25, score: Math.round(p1 * 10) / 10 },
        { key: 'vol', label: '② 변동성 충격 (EWMA 21/252)', weight: 0.20, score: Math.round(p2 * 10) / 10 },
        { key: 'rsi', label: '③ 일·주간 RSI/볼린저', weight: 0.20, score: Math.round(p3 * 10) / 10 },
        { key: 'cycle', label: '④ 52주 낙폭·사이클', weight: 0.20, score: Math.round(p4 * 10) / 10 },
        { key: 'breadth', label: '⑤ 양대 지수 동조성', weight: 0.15, score: Math.round(p5 * 10) / 10 }
      ],
      isStructuralBear,
      isCapitulation,
      isOverheated,
      volShock,
      dd252,
      bearW,
      capW,
      knifeW,
      reasonCode,
      above200Cnt,
      rising200Cnt,
      goldenCnt
    };
  }

  static _latestWithin(series, asOf, maxDays = 7) {
    if (!series || !series.priceMap || series.priceMap.size === 0) return null;
    let bestD = null, bestV = NaN;
    series.priceMap.forEach((v, d) => {
      if (isFinite(v) && v > 0 && d <= asOf && (!bestD || d > bestD)) { bestD = d; bestV = v; }
    });
    if (!bestD || Math.abs(QuantUtils.daysBetween(bestD, asOf)) > maxDays) return null;
    return { value: bestV, date: bestD };
  }

  /**
   * forceRefresh: 🔄 재분석 버튼 — 세션 메모리·IndexedDB 시세 캐시를 건너뛰고 최근 구간을 다시 수신
   * fetchVol: 보조 VIX/VXN 수신 여부 (페이지 로드 시 자동 보충은 ^GSPC/^NDX 최근 시세만 받고 VIX/VXN 은 건너뜀)
   */
  static async analyze({ offlineOnly = true, forceRefresh = false, fetchVol = !offlineOnly } = {}) {
    const curYear = MarketDataFetcher.maxAvailableYear();
    const force = !offlineOnly && !!forceRefresh;
    const loadSym = async (sym, fromYr = 1985, forceOffline = offlineOnly) => {
      let s = null;
      if (forceOffline) {
        const cachedTail = MarketDataFetcher._tail.get(MarketDataFetcher.resolveSymbol(sym));
        if (cachedTail && cachedTail.priceMap && cachedTail.priceMap.size > 0) {
          const f = PriceSeriesNormalizer.filterYears(cachedTail, fromYr, curYear);
          if (f.priceMap.size > 0) return f;
        }
      }
      try { s = await MarketDataFetcher.fetchChartData(sym, fromYr, curYear, { offlineOnly: forceOffline, force: force && !forceOffline }); } catch { s = null; }
      if (!s || !s.priceMap || s.priceMap.size === 0) {
        s = MarketDataFetcher.getOfflineFull(sym);
      }
      return s && s.priceMap && s.priceMap.size > 0 ? s : null;
    };

    const [spSeries, ndxSeries, ixicInit] = await Promise.all([
      loadSym('^GSPC', 1985, offlineOnly),
      loadSym('^NDX', 1985, offlineOnly),
      loadSym('^IXIC', 1985, true)
    ]);
    const ixicSeries = (!ndxSeries && !offlineOnly) ? await loadSym('^IXIC', 1985, false) : ixicInit;
    if (!spSeries || (!ndxSeries && !ixicSeries)) {
      return { available: false, error: 'S&P 500 또는 나스닥 100 시세 데이터가 부족합니다.' };
    }

    // ^VIX / ^VXN은 오프라인 DB와 라이브 캐시 중 더 최신 데이터를 우선 사용
    const latestKey = (s) => {
      if (!s || !s.priceMap || !s.priceMap.size) return '';
      let mx = '';
      s.priceMap.forEach((_, d) => { if (d > mx) mx = d; });
      return mx;
    };
    const pickFresherVol = (sym) => {
      const offV = MarketDataFetcher.getOfflineFull(sym);
      const liveV = this._liveVolCache.get(sym);
      if (!liveV || !liveV.priceMap || !liveV.priceMap.size) return offV;
      if (!offV || !offV.priceMap || !offV.priceMap.size) return liveV;
      return latestKey(liveV) >= latestKey(offV) ? liveV : offV;
    };
    let vixSeries = pickFresherVol('^VIX');
    let vxnSeries = pickFresherVol('^VXN');
    if (!offlineOnly && fetchVol) {
      const fetchOptVol = async (sym, cur) => {
        try {
          const r = await MarketDataFetcher.fetchChartData(sym, curYear - 2, curYear, { offlineOnly: false, force });
          if (r && r.priceMap && r.priceMap.size > 0) {
            this._liveVolCache.set(sym, r);
            return latestKey(r) >= latestKey(cur) ? r : cur;
          }
          return cur;
        } catch { return cur; }
      };
      [vixSeries, vxnSeries] = await Promise.all([
        fetchOptVol('^VIX', vixSeries),
        fetchOptVol('^VXN', vxnSeries)
      ]);
    }

    const spMap = spSeries.priceMap;
    const ndxMap = ndxSeries ? ndxSeries.priceMap : new Map();
    const ixicMap = ixicSeries ? ixicSeries.priceMap : new Map();
    const ndxDates = ndxMap.size ? Array.from(ndxMap.keys()).sort() : [];
    const firstNdxD = ndxDates.length ? ndxDates[0] : '9999-99-99';
    let scaleIxic = ndxDates.length ? 0 : 1;
    if (ndxDates.length > 0) {
      for (let k = 0; k < ndxDates.length; k++) {
        const d = ndxDates[k];
        if (Math.abs(QuantUtils.daysBetween(firstNdxD, d)) > 5) break;
        const nVal = ndxMap.get(d), iVal = ixicMap.get(d);
        if (nVal > 0 && iVal > 0) { scaleIxic = nVal / iVal; break; }
      }
    }

    const dates = [];
    spMap.forEach((v, d) => {
      if (!(v > 0)) return;
      if (d < firstNdxD) {
        if (scaleIxic > 0 && ixicMap.get(d) > 0) dates.push(d);
      } else {
        if (ndxMap.get(d) > 0) dates.push(d);
      }
    });
    dates.sort();
    const N = dates.length;
    if (N < 265) {
      return { available: false, error: `정렬된 양대 지수 데이터가 부족합니다 (${N}일).` };
    }

    const sp = new Float64Array(N), ndx = new Float64Array(N);
    const spTR = new Float64Array(N), ndxTR = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const d = dates[i];
      sp[i] = spMap.get(d);
      ndx[i] = d < firstNdxD ? ixicMap.get(d) * scaleIxic : ndxMap.get(d);
      if (i === 0) {
        spTR[0] = sp[0];
        ndxTR[0] = ndx[0];
      } else {
        const y = parseInt(d.substring(0, 4), 10);
        const spY = (INDEX_DIVIDEND_YIELD['^GSPC'](y) ?? 0.018) / GLOBAL_QUANT_CONFIG.TRADING_DAYS;
        const nqY = (d < firstNdxD ? (INDEX_DIVIDEND_YIELD['^IXIC'](y) ?? 0.009) : (INDEX_DIVIDEND_YIELD['^NDX'](y) ?? 0.006)) / GLOBAL_QUANT_CONFIG.TRADING_DAYS;
        spTR[i] = spTR[i - 1] * (sp[i] / sp[i - 1] + spY);
        ndxTR[i] = ndxTR[i - 1] * (ndx[i] / ndx[i - 1] + nqY);
      }
    }
    // 대기·분할 중인 현금의 수익: 당시 미국 단기금리(French RF 일간 → 없으면 연도별 T-Bill 표) 누적 지수.
    // 연 3% 고정은 1980~90년대(5~8%)엔 현금을 과소평가하고 2009~15·2020~21년(≈0%)엔 과대평가한다.
    const cashIdx = new Float64Array(N);
    cashIdx[0] = 1;
    for (let i = 1; i < N; i++) {
      const r = HistoricalInterestRates.rfDaily(dates[i]);
      cashIdx[i] = cashIdx[i - 1] * (1 + (isFinite(r) ? r : 0.03 / GLOBAL_QUANT_CONFIG.TRADING_DAYS));
    }

    const S = this.calcIndexIndicators(sp);
    const Q = this.calcIndexIndicators(ndx);
    const scoreObjs = new Array(N);
    const scoreState = { bearW: null, pillars: null, tier: null };
    for (let i = 260; i < N; i++) scoreObjs[i] = this.scoreAt(i, S, Q, scoreState);

    // 통합 포트폴리오(50% S&P 500 + 50% 나스닥 100) 배당 포함 총수익(TR) 향후 수익률
    const f6 = new Float64Array(N).fill(NaN);
    const f1 = new Float64Array(N).fill(NaN);
    const f2 = new Float64Array(N).fill(NaN);
    const f3 = new Float64Array(N).fill(NaN);
    const f1DD = new Float64Array(N).fill(NaN);
    for (let i = 260; i < N; i++) {
      if (i + 126 < N) f6[i] = 0.5 * ((spTR[i + 126] / spTR[i] - 1) + (ndxTR[i + 126] / ndxTR[i] - 1)) * 100;
      if (i + 252 < N) {
        f1[i] = 0.5 * ((spTR[i + 252] / spTR[i] - 1) + (ndxTR[i + 252] / ndxTR[i] - 1)) * 100;
        let mn = 0;
        for (let k = i + 1; k <= i + 252; k++) {
          const r = 0.5 * ((spTR[k] / spTR[i] - 1) + (ndxTR[k] / ndxTR[i] - 1)) * 100;
          if (r < mn) mn = r;
        }
        f1DD[i] = mn;
      }
      if (i + 504 < N) f2[i] = (Math.pow(Math.max(1e-6, 1 + 0.5 * ((spTR[i + 504] / spTR[i] - 1) + (ndxTR[i + 504] / ndxTR[i] - 1))), 0.5) - 1) * 100;
      if (i + 756 < N) f3[i] = (Math.pow(Math.max(1e-6, 1 + 0.5 * ((spTR[i + 756] / spTR[i] - 1) + (ndxTR[i + 756] / ndxTR[i] - 1))), 1 / 3) - 1) * 100;
    }

    const avg = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    const med = (a) => {
      if (!a.length) return null;
      const s = a.slice().sort((x, y) => x - y);
      const m = s.length >> 1;
      return (s.length & 1) ? s[m] : 0.5 * (s[m - 1] + s[m]);
    };
    const wr = (a) => a.length ? (a.filter(x => x > 0).length / a.length) * 100 : null;

    // 사후(표본 내) 검증 (전 거래일 집계 + 21거래일 에피소드 분리 + 252거래일 격자·겹침 보정 검정)
    const buckets = {};
    this.TIERS.forEach(t => {
      buckets[t.key] = {
        a6: [], a1: [], a2: [], a3: [], aDD: [], eps: [],
        dec: [[], [], [], []],
        h1: [], h2: []
      };
    });
    let totalDays = 0;
    const sampleEndIdx = N - 253;
    const spanStartYear = parseInt(dates[260].substring(0, 4), 10);
    const spanEndYear = parseInt((sampleEndIdx >= 260 ? dates[sampleEndIdx] : dates[N - 1]).substring(0, 4), 10);
    const spanYears = Math.max(1, spanEndYear - spanStartYear + 1);
    const spanLabel = `${spanYears}년(${spanStartYear}~${spanEndYear})`;
    // 시대·전후반 라벨은 표본 시작·끝 연도에서 동적으로 생성 (2027년 이후 데이터가 쌓여도 '20-25' 로 잘못 표기되지 않게)
    const yy = (yr) => String(yr).slice(2);
    // 각 시대 구간을 표본 구간과 교차시켜 라벨링하고, 표본이 닿지 않는 구간은 빼낸다
    // (2000년 이후 시세만 있는 폴백에서 '21-99' 같은 역순 라벨이 생기지 않게)
    const spanLabelOf = (a, b) => { const lo = Math.max(a, spanStartYear), hi = Math.min(b, spanEndYear); return lo <= hi ? `${yy(lo)}-${yy(hi)}` : null; };
    const decadeSlots = [spanLabelOf(-Infinity, 1999), spanLabelOf(2000, 2009), spanLabelOf(2010, 2019), spanLabelOf(2020, Infinity)];
    const decadeLabels = decadeSlots.filter(Boolean);
    const halfLabels = [spanLabelOf(-Infinity, 2005) || '해당 없음', spanLabelOf(2006, Infinity) || '해당 없음'];
    for (let i = 260; i <= sampleEndIdx; i++) {
      if (!isFinite(f1[i])) continue;
      const b = buckets[scoreObjs[i].tier.key];
      totalDays++;
      if (isFinite(f6[i])) b.a6.push(f6[i]);
      b.a1.push(f1[i]);
      if (isFinite(f1DD[i])) b.aDD.push(f1DD[i]);
      if (isFinite(f2[i])) b.a2.push(f2[i]);
      if (isFinite(f3[i])) b.a3.push(f3[i]);
      const eps = b.eps;
      if (!eps.length || i - eps[eps.length - 1].lastIdx >= 21) {
        eps.push({ lastIdx: i, first1y: f1[i], vals: [f1[i]] });
      } else {
        eps[eps.length - 1].lastIdx = i;
        eps[eps.length - 1].vals.push(f1[i]);
      }
      const y = parseInt(dates[i].substring(0, 4), 10);
      const dk = y < 2000 ? 0 : y < 2010 ? 1 : y < 2020 ? 2 : 3;
      b.dec[dk].push(f1[i]);
      if (y <= 2005) b.h1.push(f1[i]); else b.h2.push(f1[i]);
    }
    // 겹침 보정 검정: 252거래일 고정 격자(시작 위상 252개 평균)로 등급 평균을 추정하고,
    // 전 거래일 가중 잔차의 Hansen–Hodrick HAC 분산으로 '등급 − 나머지 기간' 차이를 검정한다 (tierEvidence 참고).
    // 방향성 등급 4개를 동시에 검정하므로 판정은 Holm 보정 p 로 한다.
    const EVID_MIN_N = 8;
    const EXPECT_DIR = { strong_buy: 1, buy: 1, neutral: 0, caution: -1, avoid: -1 };
    const tierIdx = new Int8Array(N).fill(-1);
    const tierPos = new Map(this.TIERS.map((t, k) => [t.key, k]));
    for (let i = 260; i <= sampleEndIdx; i++) tierIdx[i] = tierPos.get(scoreObjs[i].tier.key);
    const tev = this.tierEvidence(f1, tierIdx, this.TIERS.length, 260, sampleEndIdx, 252);
    const dirIdx = this.TIERS.map((t, k) => k).filter(k => (EXPECT_DIR[this.TIERS[k].key] ?? 0) !== 0 && tev[k].test && tev[k].nEff >= EVID_MIN_N && tev[k].nEffRest >= EVID_MIN_N);
    const holm = QuantUtils.holmAdjust(dirIdx.map(k => tev[k].test.p));
    dirIdx.forEach((k, j) => { tev[k].test.pAdj = holm[j]; tev[k].test.family = dirIdx.length; });
    const evidenceOf = (dir, ts) => {
      const wt = ts.test;
      if (ts.nEff < EVID_MIN_N || ts.nEffRest < EVID_MIN_N || !wt) return { level: 'insufficient', label: '표본 부족' };
      if (dir === 0) return { level: 'baseline', label: '중립 구간 (방향 주장 없음)' };
      const sameDir = Math.sign(wt.diff) === dir;
      const pj = wt.pAdj ?? wt.p;
      if (pj < 0.05) return sameDir ? { level: 'significant', label: '유의 (보정 p<0.05)' } : { level: 'reversed', label: '반대 방향으로 유의' };
      return sameDir ? { level: 'weak', label: '방향 일치 · 통계적 구분 불가' } : { level: 'contradicted', label: '방향 불일치 · 구분 불가' };
    };
    const tierStats = this.TIERS.map((t, k) => {
      const b = buckets[t.key];
      const ts = tev[k];
      const a1 = avg(b.a1);
      const aDD = avg(b.aDD);
      const decades = {};
      b.dec.forEach((arr, k) => { if (decadeSlots[k]) decades[decadeSlots[k]] = { avg: avg(arr), n: arr.length }; });
      const epFirstVals = b.eps.map(ep => ep.first1y);
      const epScaledVals = b.eps.map(ep => avg(ep.vals));
      const expectDir = EXPECT_DIR[t.key] ?? 0;
      return {
        key: t.key, label: t.label, badge: t.badge, rangeLabel: t.rangeLabel, tone: t.tone,
        count: b.a1.length,
        sharePct: totalDays > 0 ? (b.a1.length / totalDays) * 100 : 0,
        episodes: b.eps.length,
        // nonOverlap*: 252거래일 격자 위상 평균 추정치와 HAC 기반 독립 환산 표본 수(nEff)
        nonOverlapN: Math.round(ts.nEff),
        nonOverlapNEff: ts.nEff,
        nonOverlapPhaseN: ts.phaseN,
        nonOverlap1y: ts.mean,
        nonOverlapCI: ts.ci,
        nonOverlapWin: ts.win,
        restN: Math.round(ts.nEffRest),
        rest1y: ts.rest,
        vsRest: ts.test,
        expectDir,
        evidence: evidenceOf(expectDir, ts),
        epFirst1y: avg(epFirstVals),
        epFirstWin1y: wr(epFirstVals),
        epScaled1y: avg(epScaledVals),
        epScaledWin1y: wr(epScaledVals),
        avg6m: avg(b.a6), avg1y: a1, med1y: med(b.a1), win1y: wr(b.a1),
        avg2yAnn: avg(b.a2), avg3yAnn: avg(b.a3), avg1yDD: aDD,
        retPerDD: (a1 !== null && aDD !== null && aDD < 0) ? a1 / Math.abs(aDD) : null,
        decades,
        half1: { avg: avg(b.h1), n: b.h1.length },
        half2: { avg: avg(b.h2), n: b.h2.length }
      };
    });

    // 47점 미만을 원인(과열형/약세형)별로 나눠 같은 방법으로 검정 (2개 동시 검정 Holm 보정)
    const causeOf = (o) => (o.score < 47 ? this.CAUSES.findIndex(c => c.key === o.reasonCode) : -1);
    const causeIdx = new Int8Array(N).fill(-1);
    for (let i = 260; i <= sampleEndIdx; i++) { const c = causeOf(scoreObjs[i]); causeIdx[i] = c >= 0 ? c : this.CAUSES.length; }
    const tevC = this.tierEvidence(f1, causeIdx, this.CAUSES.length + 1, 260, sampleEndIdx, 252).slice(0, this.CAUSES.length);
    const cTest = tevC.filter(x => x.test && x.nEff >= EVID_MIN_N && x.nEffRest >= EVID_MIN_N);
    const holmC = QuantUtils.holmAdjust(cTest.map(x => x.test.p));
    cTest.forEach((x, j) => { x.test.pAdj = holmC[j]; x.test.family = cTest.length; });
    const causeStats = this.CAUSES.map((c, k) => ({
      key: c.key, label: c.label, desc: c.desc, tone: c.tone,
      count: tevC[k].nDays, sharePct: totalDays > 0 ? tevC[k].nDays / totalDays * 100 : 0,
      mean1y: tevC[k].mean, ci: tevC[k].ci, nEff: Math.round(tevC[k].nEff), win: tevC[k].win, rest1y: tevC[k].rest,
      vsRest: tevC[k].test, evidence: evidenceOf(-1, tevC[k]), wait: null
    }));

    // 점수–향후 1년 총수익 순위상관(IC): 252개 시작 위상별 비중첩(252거래일 격자) 표본의 스피어만 ρ 평균
    // 위상 하나당 독립 관측 수(약 40개)를 유효 표본으로 보고 Fisher z(스피어만 보정 1.06) 신뢰구간을 계산한다(보수적 근사).
    const icPhases = [];
    for (let ph = 0; ph < 252; ph++) {
      const xs = [], ys = [];
      for (let i = 260 + ph; i <= sampleEndIdx; i += 252) {
        if (isFinite(f1[i])) { xs.push(scoreObjs[i].score); ys.push(f1[i]); }
      }
      if (xs.length >= EVID_MIN_N) {
        const r = QuantUtils.spearman(xs, ys);
        if (isFinite(r)) icPhases.push({ r, n: xs.length });
      }
    }
    let ic = null;
    if (icPhases.length) {
      const rho = avg(icPhases.map(x => x.r));
      const nPer = avg(icPhases.map(x => x.n));
      const rc = Math.max(-0.999999, Math.min(0.999999, rho));
      const z = 0.5 * Math.log((1 + rc) / (1 - rc));
      const se = Math.sqrt(1.06 / Math.max(1, nPer - 3));
      // 신뢰구간과 p 값을 같은 Fisher z(1.06 보정) 통계량으로 계산해 'lo > 0' 과 'p < 0.05' 판정이 항상 일치하게 한다
      const Z975 = 1.959963984540054;
      const rs = icPhases.map(x => x.r).sort((a, b) => a - b);
      ic = {
        rho, nPerPhase: nPer, phases: icPhases.length,
        lo: Math.tanh(z - Z975 * se), hi: Math.tanh(z + Z975 * se),
        p: Math.min(1, 2 * (1 - QuantUtils.normalCDF(Math.abs(z) / se))),
        phaseMin: rs[0], phaseMax: rs[rs.length - 1]
      };
    }
    const isDesc = (vals) => vals.every((v, k) => k === 0 || (v !== null && vals[k - 1] !== null && vals[k - 1] > v));
    let orderConcordant = 0, orderPairs = 0;
    for (let a = 0; a < tierStats.length; a++) {
      for (let c = a + 1; c < tierStats.length; c++) {
        const va = tierStats[a].nonOverlap1y, vc = tierStats[c].nonOverlap1y;
        if (va === null || vc === null) continue;
        orderPairs++;
        if (va > vc) orderConcordant++;
      }
    }
    const evidence = {
      method: 'grid252_phaseavg_hansen_hodrick',
      multipleTesting: 'holm',
      minN: EVID_MIN_N,
      ic,
      supported: !!(ic && ic.lo > 0),
      tiersTested: tierStats.filter(t => t.expectDir !== 0 && t.evidence.level !== 'insufficient').length,
      tiersSignificant: tierStats.filter(t => t.evidence.level === 'significant').length,
      orderConcordant,
      orderPairs,
      overlapOrderMonotone: isDesc(tierStats.map(t => t.avg1y)),
      nonOverlapOrderMonotone: isDesc(tierStats.map(t => t.nonOverlap1y))
    };

    // 기회비용 검증: 과열·주의(<47점) 독립 에피소드에서 현금(당시 미국 단기금리) 대기(최대 6개월/≥60점 전환 시 투입) vs 즉시 투입
    const waitTrials = [];
    let lastWaitIdx = -999;
    const waitEndIdx = N - 757;
    let cashLnSum = 0, cashDaySum = 0;
    for (let i = 260; i <= waitEndIdx; i++) {
      if (scoreObjs[i].score >= 47 || !isFinite(f1[i]) || !isFinite(f3[i])) continue;
      if (i - lastWaitIdx < 21) continue;
      lastWaitIdx = i;
      const maxJ = Math.min(i + 126, N - 1);
      let j = maxJ;
      for (let k = i + 1; k <= maxJ; k++) {
        if (scoreObjs[k].score >= 60) { j = k; break; }
      }
      const w = j - i;
      const cashF = cashIdx[j] / cashIdx[i];
      cashLnSum += Math.log(cashF); cashDaySum += w;
      const wait1y = (cashF * (0.5 * (spTR[i + 252] / spTR[j] + ndxTR[i + 252] / ndxTR[j])) - 1) * 100;
      const wait3yAnn = (Math.pow(Math.max(1e-6, cashF * 0.5 * (spTR[i + 756] / spTR[j] + ndxTR[i + 756] / ndxTR[j])), 1 / 3) - 1) * 100;
      waitTrials.push({ idx: i, waitDays: w, diff1y: wait1y - f1[i], diff3yAnn: wait3yAnn - f3[i] });
    }
    // 21거래일 간격 시행의 1년·3년 창이 서로 겹치므로 평균 초과수익의 신뢰구간은 겹침(HAC) 보정으로 계산
    const waitTrialsIdx = waitTrials.map(x => x.idx);
    const waitAnalysis = waitTrials.length > 0 ? {
      trials: waitTrials.length,
      winPct: (waitTrials.filter(x => x.diff1y > 0).length / waitTrials.length) * 100,
      avgWaitDays: avg(waitTrials.map(x => x.waitDays)),
      edge1y: avg(waitTrials.map(x => x.diff1y)),
      edge3yAnn: avg(waitTrials.map(x => x.diff3yAnn)),
      edge1yCI: this.overlapMeanCI(waitTrials.map(x => x.diff1y), waitTrialsIdx, 251),
      edge3yCI: this.overlapMeanCI(waitTrials.map(x => x.diff3yAnn), waitTrialsIdx, 755),
      cashBasis: 'us_short_rate',
      // 대기 기간 동안 실제로 적용된 현금 금리(연환산, 대기 일수 가중)
      avgCashAnnPct: cashDaySum > 0 ? (Math.exp(cashLnSum / cashDaySum * GLOBAL_QUANT_CONFIG.TRADING_DAYS) - 1) * 100 : null,
      maxWaitMonths: 6
    } : null;
    // 같은 대기 시행을 진입일의 원인별로 나눈 결과
    causeStats.forEach((c, k) => {
      const tr = waitTrials.filter(x => causeOf(scoreObjs[x.idx]) === k);
      if (tr.length) c.wait = { trials: tr.length, winPct: tr.filter(x => x.diff1y > 0).length / tr.length * 100, edge1y: avg(tr.map(x => x.diff1y)), ci: this.overlapMeanCI(tr.map(x => x.diff1y), tr.map(x => x.idx), 251) };
    });

    const contribution = this.contributionRules({ dates, scores: scoreObjs.map(o => (o ? o.score : NaN)), spTR, ndxTR, cashIdx });

    const risk = this.riskOutlook({ dates, spTR, ndxTR, rv: S.rv21.map((v, i) => 0.5 * (v + Q.rv21[i])) });

    // 목돈 투입 방식 비교: 일시 투입 vs K회(21거래일 간격) 균등 분할 — 아직 넣지 않은 돈은 당시 미국 단기금리 현금.
    // 첫 투입일부터 252거래일 뒤 평가액 차이(분할 − 일시, %p). 매일을 시작일로 쓰므로 1년 창이 겹친다 → HAC(251시차) 구간.
    const SPLIT_PLANS = [3, 6];
    const splitStat = (vals, idxs) => {
      if (vals.length < 3) return null;
      const ci = this.overlapMeanCI(vals, idxs, 251);
      return {
        n: vals.length, mean: avg(vals),
        winPct: (vals.filter(x => x > 0).length / vals.length) * 100,
        lo: ci?.lo ?? null, hi: ci?.hi ?? null, nEff: ci?.nEff ?? null
      };
    };
    const splitAnalysis = {
      horizonDays: 252, spacingDays: 21, cashBasis: 'us_short_rate',
      plans: SPLIT_PLANS.map(K => {
        const groups = {}; this.TIERS.forEach(t => { groups[t.key] = { v: [], i: [] }; });
        const allV = [], allI = [];
        for (let i = 260; i <= sampleEndIdx; i++) {
          if (!isFinite(f1[i])) continue;
          let v = 0;
          for (let q = 0; q < K; q++) {
            const ent = i + 21 * q;
            v += (cashIdx[ent] / cashIdx[i]) * 0.5 * (spTR[i + 252] / spTR[ent] + ndxTR[i + 252] / ndxTR[ent]);
          }
          const diff = (v / K - 1) * 100 - f1[i];
          const g = groups[scoreObjs[i].tier.key];
          g.v.push(diff); g.i.push(i);
          allV.push(diff); allI.push(i);
        }
        const byTier = {};
        this.TIERS.forEach(t => { byTier[t.key] = splitStat(groups[t.key].v, groups[t.key].i); });
        return { months: K, all: splitStat(allV, allI), byTier };
      })
    };

    // 원화 투자자 기준(환노출): 향후 1년 달러 총수익 × 원/달러 환율 변화. 일간 환율이 있고 원화가 자유변동환율제였던 1997-12-16 이후만 계산한다.
    // 공포 국면엔 원화가 약세였다가 이후 회복하는 경향이 있어, 달러 기준 등급 간 차이가 원화 기준에선 줄어들 수 있다.
    let krwBasis = null;
    const fxSeries = MarketDataFetcher.getOfflineFull('KRW=X');
    if (fxSeries && fxSeries.priceMap && fxSeries.priceMap.size > 250) {
      const fxD = Array.from(fxSeries.priceMap.keys()).filter(dt => fxSeries.priceMap.get(dt) > 0).sort();
      const fxAt = new Float64Array(N).fill(NaN);
      let p = -1;
      for (let i = 0; i < N; i++) {
        while (p + 1 < fxD.length && fxD[p + 1] <= dates[i]) p++;
        if (p >= 0 && QuantUtils.daysBetween(fxD[p], dates[i]) <= 7) fxAt[i] = fxSeries.priceMap.get(fxD[p]);
      }
      const f1K = new Float64Array(N).fill(NaN), f1U = new Float64Array(N).fill(NaN), fx1y = new Float64Array(N).fill(NaN);
      let loK = -1;
      for (let i = 260; i <= sampleEndIdx; i++) {
        if (dates[i] < FxHistory.FREE_FLOAT_FROM || !isFinite(f1[i]) || !(fxAt[i] > 0) || !(fxAt[i + 252] > 0)) continue;
        if (loK < 0) loK = i;
        fx1y[i] = (fxAt[i + 252] / fxAt[i] - 1) * 100;
        f1K[i] = ((1 + f1[i] / 100) * (fxAt[i + 252] / fxAt[i]) - 1) * 100;
        f1U[i] = f1[i];
      }
      if (loK >= 0 && sampleEndIdx - loK >= 252 * 5) {
        const tevK = this.tierEvidence(f1K, tierIdx, this.TIERS.length, loK, sampleEndIdx, 252);
        const tevU = this.tierEvidence(f1U, tierIdx, this.TIERS.length, loK, sampleEndIdx, 252);
        const dirK = this.TIERS.map((t, k) => k).filter(k => (EXPECT_DIR[this.TIERS[k].key] ?? 0) !== 0 && tevK[k].test && tevK[k].nEff >= EVID_MIN_N && tevK[k].nEffRest >= EVID_MIN_N);
        const holmK = QuantUtils.holmAdjust(dirK.map(k => tevK[k].test.p));
        dirK.forEach((k, j) => { tevK[k].test.pAdj = holmK[j]; tevK[k].test.family = dirK.length; });
        krwBasis = {
          from: dates[loK], to: dates[sampleEndIdx],
          byTier: this.TIERS.map((t, k) => {
            let fxSum = 0, fxN = 0;
            for (let i = loK; i <= sampleEndIdx; i++) if (tierIdx[i] === k && isFinite(fx1y[i])) { fxSum += fx1y[i]; fxN++; }
            return {
              key: t.key,
              usd: tevU[k].mean, krw: tevK[k].mean, krwCI: tevK[k].ci, nEff: Math.round(tevK[k].nEff),
              krwRest: tevK[k].rest, test: tevK[k].test, fx1yAvg: fxN ? fxSum / fxN : null,
              evidence: evidenceOf(EXPECT_DIR[t.key] ?? 0, tevK[k])
            };
          })
        };
      }
    }

    // 최신 스냅샷 및 VIX/VXN(실시간 수신값 우선, 미보유 시 EWMA 21일 실현변동성 근사)
    const last = N - 1;
    const asOf = dates[last];
    const vixProxy = Math.max(9, S.rv21[last] * 1.12 + 3.0);
    const vxnProxy = Math.max(12, Q.rv21[last] * 1.08 + 3.5);
    const vixLive = this._latestWithin(vixSeries, asOf, 7);
    const vxnLive = this._latestWithin(vxnSeries, asOf, 7);
    const vix = vixLive ? { value: vixLive.value, date: vixLive.date, source: 'live', proxy: vixProxy } : { value: vixProxy, date: asOf, source: 'proxy', proxy: vixProxy };
    const vxn = vxnLive ? { value: vxnLive.value, date: vxnLive.date, source: 'live', proxy: vxnProxy } : { value: vxnProxy, date: asOf, source: 'proxy', proxy: vxnProxy };

    const snap = (P, ind) => ({
      close: P[last], sma20: ind.sma20[last], sma50: ind.sma50[last], sma200: ind.sma200[last],
      disp200: ind.disp200[last], disp50: ind.disp50[last], cross: ind.cross[last], slope200: ind.slope200[last],
      dd252: ind.dd252[last], mom252: ind.mom252[last], rv21: ind.rv21[last], rv252: ind.rv252[last],
      volRatio: ind.volRatio[last], rsi14: ind.rsi14[last], rsiW14: ind.rsiW14[last], boll20: ind.boll20[last]
    });
    const sp500 = snap(sp, S);
    const ndxSnap = snap(ndx, Q);
    const integrated = {
      disp200: 0.5 * (sp500.disp200 + ndxSnap.disp200),
      disp50: 0.5 * (sp500.disp50 + ndxSnap.disp50),
      cross: 0.5 * (sp500.cross + ndxSnap.cross),
      slope200: 0.5 * (sp500.slope200 + ndxSnap.slope200),
      dd252: 0.5 * (sp500.dd252 + ndxSnap.dd252),
      mom252: 0.5 * (sp500.mom252 + ndxSnap.mom252),
      rv21: 0.5 * (sp500.rv21 + ndxSnap.rv21),
      rv252: 0.5 * (sp500.rv252 + ndxSnap.rv252),
      volRatio: 0.5 * (sp500.volRatio + ndxSnap.volRatio),
      rsi14: 0.5 * (sp500.rsi14 + ndxSnap.rsi14),
      rsiW14: 0.5 * (sp500.rsiW14 + ndxSnap.rsiW14),
      boll20: 0.5 * (sp500.boll20 + ndxSnap.boll20)
    };
    const current = scoreObjs[last];
    const reasons = [];
    const underStress = integrated.dd252 <= -4 || integrated.disp50 < 0 || integrated.rsi14 < 50;
    if (integrated.volRatio >= 1.45 && underStress) {
      const sbLv = tierStats.find(t => t.key === 'strong_buy')?.evidence?.level;
      reasons.push(`양대 지수 변동성 충격비율(EWMA 21/252) 평균 ${integrated.volRatio.toFixed(2)}배로 급등한 공포 국면입니다 — 사후 표본(${spanStartYear}~${spanEndYear}년)에서는 이후 1년 평균 반등이 컸던 조건이지만, ${sbLv === 'significant' ? '1년 창 겹침과 다중검정을 보정한 검정에서도 유의했던 조건입니다(표본 내 결과).' : '1년 창 겹침과 다중검정을 보정한 검정에서는 유의하게 확인되지 않은 신호입니다.'}`);
    } else if (integrated.volRatio < 0.72 && integrated.rv21 < 13) {
      reasons.push(`변동성 충격비율(EWMA 21/252) ${integrated.volRatio.toFixed(2)}배·연 변동성 ${integrated.rv21.toFixed(1)}%로 변동성이 매우 낮은(안일한) 상태입니다.`);
    }
    // 등급 완충으로 '과열' 등급이 유지되는 47~49점에서도 과열 근거를 보여 준다 (reasonCode 는 47점 미만에서만 'overheated')
    if (current.reasonCode === 'overheated' || (current.isOverheated && ['caution', 'avoid'].includes(current.tier.key))) {
      const ovParts = [];
      if (integrated.disp200 > 12) ovParts.push(`200일선 이격 +${integrated.disp200.toFixed(1)}%`);
      if (integrated.mom252 > 30) ovParts.push(`12개월 상승률 +${integrated.mom252.toFixed(1)}%`);
      if (integrated.rsi14 > 65 && integrated.rsiW14 > 60) ovParts.push(`일/주간 RSI ${integrated.rsi14.toFixed(1)}/${integrated.rsiW14.toFixed(1)}`);
      reasons.push(`과열 신호 감지(${ovParts.length ? ovParts.join(' · ') : `200일선 이격 +${integrated.disp200.toFixed(1)}%`}) — 장기 평균 대비 과열 지표가 높은 상태입니다.`);
    } else if (current.isStructuralBear && !current.isCapitulation) {
      reasons.push(`S&P 500·나스닥 모두 약세 추세(200일선 하회/데드크로스)이나 뚜렷한 투매·공포 충격은 아직 나타나지 않은 상태입니다.`);
    } else if (current.isStructuralBear && current.isCapitulation) {
      reasons.push(`구조적 약세 구간에서 강한 변동성 충격·과매도 투매 신호가 함께 나타난 상태입니다.`);
    } else if (current.above200Cnt === 2 && integrated.disp200 > 12) {
      reasons.push(`양대 지수 모두 200일선 위 +${integrated.disp200.toFixed(1)}%로 장기 추세선 대비 이격이 큰 상태입니다.`);
    } else if (integrated.disp200 <= 4 && integrated.disp200 >= -6) {
      reasons.push(`양대 지수 200일선 평균 이격 ${integrated.disp200 >= 0 ? '+' : ''}${integrated.disp200.toFixed(1)}%(S&P ${sp500.disp200 >= 0 ? '+' : ''}${sp500.disp200.toFixed(1)}% / 나스닥 ${ndxSnap.disp200 >= 0 ? '+' : ''}${ndxSnap.disp200.toFixed(1)}%)로 장기 추세선 부근에 있습니다.`);
    }
    reasons.push(`52주 고점 대비 평균 낙폭 ${integrated.dd252.toFixed(1)}% (S&P ${sp500.dd252.toFixed(1)}% / 나스닥 ${ndxSnap.dd252.toFixed(1)}%), 12개월 수익률 ${integrated.mom252 >= 0 ? '+' : ''}${integrated.mom252.toFixed(1)}%.`);
    reasons.push(`RSI 일간 ${integrated.rsi14.toFixed(1)} · 주간 ${integrated.rsiW14.toFixed(1)} · 볼린저 위치 ${integrated.boll20 >= 0 ? '+' : ''}${integrated.boll20.toFixed(2)} (하단 -1 / 상단 +1).`);
    if ((vix.source === 'live' && Math.abs(vix.value - vix.proxy) >= 5) || (vxn.source === 'live' && Math.abs(vxn.value - vxn.proxy) >= 5)) {
      reasons.push(`실시간 옵션 내재변동성(VIX ${vix.value.toFixed(1)} / VXN ${vxn.value.toFixed(1)})이 EWMA 실현변동성 근사(${vix.proxy.toFixed(1)} / ${vxn.proxy.toFixed(1)})와 괴리를 보입니다 — ②번 축 점수는 ${spanYears}년 일관성을 위해 EWMA 충격비율을 사용하므로 단기 이벤트성 공포·안도 여부를 함께 참고하세요.`);
    }
    const score5dAgo = last - 5 >= 260 ? scoreObjs[last - 5].score : null;
    const score20dAgo = last - 20 >= 260 ? scoreObjs[last - 20].score : null;
    const delta5d = score5dAgo !== null ? Math.round((current.score - score5dAgo) * 10) / 10 : null;
    const delta20d = score20dAgo !== null ? Math.round((current.score - score20dAgo) * 10) / 10 : null;
    const idx5d = last >= 5 ? 50 * (sp[last] / sp[last - 5] + ndx[last] / ndx[last - 5] - 2) : null;
    const trend = this.trendFor(delta5d, idx5d, current);
    current.score5dAgo = score5dAgo;
    current.score20dAgo = score20dAgo;
    current.delta5d = delta5d;
    current.delta20d = delta20d;
    current.idx5d = idx5d;
    current.trend = trend;
    current.cause = this.CAUSES[causeOf(current)]?.key || null;
    // 등급 안정성: 경계(72/60/47/35)에 ±2점 완충을 둬도 등급은 연 12회 안팎 바뀐다 (완충이 없으면 약 20회)
    // → 최근 20거래일 중 같은 등급이었던 날 수와, 실제로 등급이 바뀌는 점수(경계 ∓ 완충)까지의 거리를 함께 보여 준다.
    {
      const from20 = Math.max(260, last - 19);
      let same = 0;
      for (let k = from20; k <= last; k++) if (scoreObjs[k].tier.key === current.tier.key) same++;
      const ti = this.TIERS.findIndex(x => x.key === current.tier.key);
      const lowerB = current.tier.min > 0 ? current.tier.min - this.TIER_BUFFER : null;
      const upperB = ti > 0 ? this.TIERS[ti - 1].min + this.TIER_BUFFER : null;
      const rawTier = this.tierOf(current.score);
      const toLower = lowerB !== null ? Math.round((current.score - lowerB) * 10) / 10 : null;
      const toUpper = upperB !== null ? Math.round((upperB - current.score) * 10) / 10 : null;
      const gaps = [toLower, toUpper].filter(v => v !== null);
      current.stability = {
        sameTierDays: same, windowDays: last - from20 + 1,
        lowerBound: lowerB, upperBound: upperB, toLower, toUpper, buffer: this.TIER_BUFFER,
        // 점수는 이미 옆 등급의 구간에 들어섰지만 완충 때문에 등급이 유지되는 상태
        heldFrom: rawTier.key !== current.tier.key ? rawTier.key : null,
        nearBoundary: gaps.length > 0 && Math.min(...gaps) < 3
      };
    }
    // C1: 행동 문구는 현재 등급의 겹침 보정 판정 수준에 맞춰 결정 (유의하지 않으면 중립 문구)
    current.stateText = this.stateTextFor(current);
    current.guidance = this.guidanceFor(current.tier, tierStats.find(t => t.key === current.tier.key), current.stateText);
    current.reasons = reasons;

    // 역사적 주요 변곡점 검증 결과 (가용 구간 내 항목만 포함)
    const landmarks = [];
    for (const [dt, event] of this.LANDMARKS) {
      if (dt < dates[260] || dt > dates[last]) continue;
      const idx = QuantUtils.lowerBound(dates, dt);
      const useIdx = Math.min(N - 1, Math.max(260, idx));
      if (Math.abs(QuantUtils.daysBetween(dates[useIdx], dt)) > 14) continue;
      const so = scoreObjs[useIdx];
      landmarks.push({
        date: dates[useIdx], event, score: so.score, tierKey: so.tier.key, tierLabel: so.tier.label,
        fwd1y: isFinite(f1[useIdx]) ? f1[useIdx] : null,
        fwd2yAnn: isFinite(f2[useIdx]) ? f2[useIdx] : null
      });
    }

    // 역사적 추이 차트용 주간(5거래일) 시계열
    const hDates = [], hScores = [], hComp = [];
    const baseSp = sp[260], baseNdx = ndx[260];
    for (let i = 260; i < N; i += 5) {
      hDates.push(dates[i]);
      hScores.push(scoreObjs[i].score);
      hComp.push(Math.round(100 * Math.sqrt((sp[i] / baseSp) * (ndx[i] / baseNdx)) * 100) / 100);
    }
    if (hDates[hDates.length - 1] !== dates[last]) {
      hDates.push(dates[last]);
      hScores.push(scoreObjs[last].score);
      hComp.push(Math.round(100 * Math.sqrt((sp[last] / baseSp) * (ndx[last] / baseNdx)) * 100) / 100);
    }

    // 데이터 신선도: 기준일 이후 미국 시장에서 마감된 거래일 수 (0 이면 최신)
    const latestClosed = MarketDataFetcher.lastClosedDateStr('SPY');
    const staleTradingDays = MarketDataFetcher.countTradingDaysBetween('SPY', asOf, latestClosed);

    const db = MarketDataFetcher._offlineDB();
    const offlineDbMeta = {
      priceType: db?.meta?.priceType || null,
      lastDate: db?.meta?.lastDate || null,
      hasVix: !!(db?.prices?.['^VIX'] && Object.keys(db.prices['^VIX']).length),
      hasVxn: !!(db?.prices?.['^VXN'] && Object.keys(db.prices['^VXN']).length)
    };

    return {
      available: true,
      asOf,
      sampleStart: dates[260],
      sampleEnd: sampleEndIdx >= 260 ? dates[sampleEndIdx] : dates[last],
      spanYears,
      spanLabel,
      decadeLabels,
      halfLabels,
      totalDays,
      totalWeeks: Math.round(totalDays / 5),
      forwardReturnBasis: 'total_return',
      current,
      sp500,
      ndx: ndxSnap,
      integrated,
      vix,
      vxn,
      tierStats,
      evidence,
      waitAnalysis,
      splitAnalysis,
      causeStats,
      contribution,
      risk,
      krwBasis,
      latestClosed,
      staleTradingDays,
      landmarks,
      history: { dates: hDates, scores: hScores, compIndex: hComp },
      dataSource: spSeries.source || 'offline',
      offlineDbMeta,
      tailFailed: !!(spSeries.tailFailed || (ndxSeries ? ndxSeries.tailFailed : ixicSeries?.tailFailed)),
      refreshFailed: !!(spSeries.refreshFailed || (ndxSeries ? ndxSeries.refreshFailed : ixicSeries?.refreshFailed)),
      forceRefreshed: force
    };
  }
}

"""offline_market_db.js 재생성 스크립트 (Yahoo Finance / yfinance)

사용법:  pip install "yfinance>=0.2.40"  →  python scripts/build_market_db.py
  - 1985년부터 각 종목의 분할조정 원주가(Close)와 배당(현금분배)을 받아
    저장소 루트의 offline_market_db.js 를 만듭니다.
  - 안전장치: 수신 실패·데이터 급감·검증 실패 종목은 기존 파일의 데이터를 그대로 유지합니다.
  - 자체 검증: Adj Close + 배당을 이용해 원주가 역산 오차를 교차검증합니다.
"""
import datetime
import json
import math
import os
import sys
import time

import yfinance as yf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "offline_market_db.js")
START = "1985-01-01"

# 앱의 TICKER_UNIVERSE 심볼 + 백필 기초자산 + 환율
SYMBOLS = [
    "SPY", "QQQ", "SPMO", "VOO", "VTI", "QQQM", "TLT", "GLD", "IWM", "SMH", "XLK", "XLE", "SCHD", "JEPI", "ARKK",
    "QLD", "TQQQ", "SSO", "UPRO", "SOXL", "GGLL", "SQQQ", "TMF",
    "AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "BRK-B", "LLY", "TSM", "AVGO",
    "KRW=X", "^GSPC", "^NDX", "^IXIC", "^SOX", "^TYX", "^KS11", "^VIX", "^VXN",
    "005930.KS", "000660.KS", "005380.KS", "000270.KS", "035420.KS", "035720.KS", "068270.KS", "105560.KS",
    "207940.KS", "373220.KS",
]
NO_DIVIDEND = {"KRW=X", "^GSPC", "^NDX", "^IXIC", "^SOX", "^TYX", "^KS11", "^VIX", "^VXN"}

# 배당 이상치 교차검증 (Close vs Adj Close)
#  - 단일 배당률(배당 ÷ 직전 종가)이 DIV_SUSPECT_YIELD 이상이면 '의심'으로 보고서에 경고
#  - 의심 배당 중 Yahoo Adj Close 의 조정계수 변화가 배당률과 DIV_ADJ_TOL 이상 어긋나면(배당 목록과 수정주가가 서로 모순) 자동 제외
#  - DIV_EXCLUDE: 원자료(공시 등)로 오류를 확인한 배당을 수동 제외  예) {"000660.KS": ["2003-12-29"]}
DIV_SUSPECT_YIELD = 0.10
DIV_ADJ_TOL = 0.005
DIV_EXCLUDE = {}


def sig(v, digits=6):
    """유효숫자 반올림 (소형가 종목 정밀도 유지)"""
    if v == 0 or not math.isfinite(v):
        return 0.0
    return float(f"{v:.{digits}g}")


def _finite_pos(v):
    """NaN/None/Inf 안전 양수 변환 (불량 값은 0.0 반환)"""
    try:
        fv = float(v)
    except (TypeError, ValueError):
        return 0.0
    return fv if (math.isfinite(fv) and fv > 0) else 0.0


def closed_cutoff_date(sym, now_utc=None):
    """거래소 타임존 마감(KR 15:40 KST, US 16:30 ET) 기준 마지막 확정 거래일 YYYY-MM-DD"""
    is_dom = sym.endswith(".KS") or sym.endswith(".KQ") or sym == "^KS11"
    tz_name = "Asia/Seoul" if is_dom else "America/New_York"
    cutoff_min = 15 * 60 + 40 if is_dom else 16 * 60 + 30
    if now_utc is None:
        now_utc = datetime.datetime.now(datetime.timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        local_dt = now_utc.astimezone(ZoneInfo(tz_name))
    except Exception:  # noqa: BLE001
        offset = datetime.timedelta(hours=9 if is_dom else -5)
        local_dt = now_utc.astimezone(datetime.timezone(offset))
    d = local_dt.date()
    if local_dt.hour * 60 + local_dt.minute < cutoff_min:
        d -= datetime.timedelta(days=1)
    return d.isoformat()


def load_existing():
    if not os.path.exists(OUT):
        return {"prices": {}, "divs": {}}
    with open(OUT, encoding="utf-8") as f:
        s = f.read()
    try:
        return json.loads(s[s.index("{"):s.rindex("}") + 1])
    except Exception as e:  # noqa: BLE001
        print(f"[경고] 기존 파일 파싱 실패: {e}")
        return {"prices": {}, "divs": {}}


def adj_to_raw(adj, divs):
    """기존 adjclose 기반 데이터를 raw(분할조정 종가)로 변환 (유지 폴백 정합성용)"""
    dates = sorted(adj)
    raw, f = {}, 1.0
    for i in range(len(dates) - 1, -1, -1):
        d = dates[i]
        raw[d] = sig(adj[d] / f)
        D = divs.get(d)
        if D and i > 0:
            prev_raw = adj[dates[i - 1]] / f + D
            y = D / prev_raw
            if 0 < y < 0.35:
                f *= 1 - y
    return raw


def reconstruct_error(adj, divs, close):
    """앱과 동일한 역산: raw[i] = adj[i]/f, 배당일 e에서 f *= 1 - D/(adj[e-1]/f + D). 종가 대비 최대 오차 반환"""
    dates = sorted(adj)
    if not dates:
        return 0.0
    last_c = close.get(dates[-1])
    f = (adj[dates[-1]] / last_c) if (last_c and last_c > 0) else 1.0
    worst = 0.0
    for i in range(len(dates) - 1, -1, -1):
        d = dates[i]
        raw = adj[d] / f
        c = close.get(d)
        if c and c > 0:
            worst = max(worst, abs(raw / c - 1))
        D = divs.get(d)
        if D and i > 0:
            prev_raw = adj[dates[i - 1]] / f + D
            y = D / prev_raw
            if 0 < y < 0.35:
                f *= 1 - y
    return worst


def audit_dividends(sym, divs, adj, close):
    """배당 이상치 교차검증. (정리된 배당, 경고 문자열 목록, 역산 교차검증용 배당) 반환

    역산 교차검증용 배당 = 남긴 배당 + 수동 제외 배당. 수동 제외는 Yahoo Adj Close 가 반영한 배당을
    총수익에서 빼기로 한 결정이라 Adj Close 정합성 점검에는 그대로 포함하고, 자동 제외(Adj Close 가
    반영하지 않은 배당)만 점검에서도 뺀다.

    직전 거래일 p, 배당일 d 에 대해
      배당률 y_div = D / close[p]
      수정주가 조정계수 변화 y_adj = 1 - (adj[p]/close[p]) / (adj[d]/close[d])
    Yahoo Adj Close 가 해당 배당을 반영했다면 y_adj ≈ y_div 이다.
    """
    dates = sorted(close)
    pos = {d: i for i, d in enumerate(dates)}
    kept, notes, check = {}, [], {}
    manual = set(DIV_EXCLUDE.get(sym, []))
    for d, D in sorted(divs.items()):
        if d in manual:
            notes.append(f"{d} {D:g} 수동 제외")
            check[d] = D
            continue
        i = pos.get(d)
        if i is None or i == 0:
            kept[d] = check[d] = D
            continue
        p = dates[i - 1]
        cp, cd = close.get(p), close.get(d)
        ap, ad = adj.get(p), adj.get(d)
        y_div = D / cp if cp else 0.0
        if y_div < DIV_SUSPECT_YIELD:
            kept[d] = check[d] = D
            continue
        y_adj = None
        if cp and cd and ap and ad:
            y_adj = 1 - (ap / cp) / (ad / cd)
        if y_adj is not None and abs(y_adj - y_div) > DIV_ADJ_TOL:
            notes.append(f"{d} {D:g} (배당률 {y_div:.1%}, 수정주가 반영 {y_adj:.1%}) 자동 제외")
            continue
        kept[d] = check[d] = D
        adj_txt = f", 수정주가 반영 {y_adj:.1%}" if y_adj is not None else ""
        notes.append(f"{d} {D:g} (배당률 {y_div:.1%}{adj_txt}) 의심 — 원자료 확인 필요")
    return kept, notes, check


def fetch(sym):
    h = yf.Ticker(sym).history(start=START, auto_adjust=False, actions=True, repair=False)
    if h is None or h.empty:
        raise RuntimeError("빈 응답")
    cutoff = closed_cutoff_date(sym)
    adj, close, raw_p, div1, div2 = {}, {}, {}, {}, {}
    for ts, row in h.iterrows():
        d = ts.strftime("%Y-%m-%d")
        if d > cutoff:  # 장중 미확정 봉 제외
            continue
        af = _finite_pos(row.get("Adj Close"))
        cf = _finite_pos(row.get("Close"))
        if af > 0:
            adj[d] = sig(af)
        if cf > 0:
            close[d] = cf
            raw_p[d] = sig(cf)
        dv = _finite_pos(row.get("Dividends", 0))
        cg = _finite_pos(row.get("Capital Gains", 0)) if "Capital Gains" in h.columns else 0.0
        if dv > 0:
            div1[d] = sig(dv)
        if dv + cg > 0:
            div2[d] = sig(dv + cg)
    if len(raw_p) < 20:
        raise RuntimeError(f"데이터 부족 ({len(raw_p)}행)")
    first_d = min(raw_p)
    div1 = {d: v for d, v in div1.items() if d >= first_d}
    div2 = {d: v for d, v in div2.items() if d >= first_d}
    if sym in NO_DIVIDEND:
        return raw_p, {}, 0.0, []
    # 배당만 / 배당+자본이득 중 Adj Close 역산 오차가 작은 쪽 선택 (교차검증)
    e1 = reconstruct_error(adj, div1, close)
    e2 = reconstruct_error(adj, div2, close) if div2 != div1 else e1
    divs, err = (div2, e2) if e2 < e1 else (div1, e1)
    # 배당 이상치(Close vs Adj Close) 교차검증 — 원주가(raw) 저장이므로 배당만 빼면 가격은 그대로 유지됨
    checked_from = divs
    divs, notes, check = audit_dividends(sym, divs, adj, close)
    # 자동 제외가 있었다면 역산 오차를 남은(점검용) 배당으로 다시 계산 — 제외 전 오차로 판정하면
    # Adj Close 와 모순되는 가짜 고배당을 걸러 낸 종목이 '교차검증 실패'로 통째로 구 데이터 유지(KEEP)된다
    if check != checked_from:
        err = reconstruct_error(adj, check, close)
    return raw_p, divs, err, notes


def main():
    old = load_existing()
    old_is_raw = old.get("meta", {}).get("priceType") == "raw"
    prices, divs, report = {}, {}, []
    for sym in SYMBOLS:
        prev_p = old.get("prices", {}).get(sym, {})
        prev_d = old.get("divs", {}).get(sym, {})
        try:
            p, d, err, div_notes = None, None, None, []
            for attempt in range(3):
                try:
                    p, d, err, div_notes = fetch(sym)
                    break
                except Exception:  # noqa: BLE001
                    if attempt == 2:
                        raise
                    time.sleep(3 * (attempt + 1))
            if prev_p and len(p) < 0.9 * len(prev_p):
                raise RuntimeError(f"행 수 급감 {len(prev_p)}→{len(p)}")
            if prev_p and max(p) < max(prev_p):
                raise RuntimeError(f"마지막 날짜 후퇴 {max(prev_p)}→{max(p)}")
            if err is not None and err > 0.03:
                raise RuntimeError(f"원주가 역산 교차검증 실패 (최대 오차 {err:.1%})")
            prices[sym], divs[sym] = p, d
            report.append(f"OK   {sym:10s} {min(p)} ~ {max(p)}  {len(p):5d}행  배당 {len(d):3d}건  교차검증오차 {err:.3%}")
            for note in div_notes:
                report.append(f"     [배당 점검] {sym}: {note}")
        except Exception as e:  # noqa: BLE001
            if prev_p:
                first_d = min(prev_p)
                prev_d = {d: v for d, v in prev_d.items() if d >= first_d}
                if not old_is_raw and sym not in NO_DIVIDEND:
                    prices[sym] = adj_to_raw(prev_p, prev_d)
                else:
                    prices[sym] = prev_p
                divs[sym] = prev_d
                report.append(f"KEEP {sym:10s} 기존 데이터 유지 ({e})")
            else:
                report.append(f"KEEP {sym:10s} 신규 심볼 수신 실패 — 빈 항목 생략 ({e})")
    kept = sum(1 for r in report if r.startswith("KEEP"))
    if kept == len(report):
        print("\n".join(report))
        sys.exit("모든 종목 수신 실패 — 파일 내용은 기존과 동일합니다.")
    # 목록에서 빠진 기존 심볼도 보존
    for sym, v in old.get("prices", {}).items():
        if sym not in prices:
            od = old.get("divs", {}).get(sym, {})
            if v:
                first_d = min(v)
                od = {d: val for d, val in od.items() if d >= first_d}
            prices[sym] = adj_to_raw(v, od) if (v and not old_is_raw and sym not in NO_DIVIDEND) else v
            divs[sym] = od

    if prices.get("SPY"):
        last = max(prices["SPY"])
    else:
        non_empty = [max(v) for v in prices.values() if v]
        last = max(non_empty) if non_empty else ""
    meta = {"priceType": "raw", "source": "Yahoo Finance (yfinance) Split-Adjusted Close + Dividends (AdjClose cross-verified)",
            "built": datetime.date.today().isoformat(), "lastDate": last}
    # 종목당 한 줄 → git 변경분(diff) 최소화
    lines = ["const EMBEDDED_OFFLINE_MARKET_DB = {", f'"meta": {json.dumps(meta, ensure_ascii=False)},', '"prices": {']
    keys = list(prices)
    for i, k in enumerate(keys):
        body = json.dumps(dict(sorted(prices[k].items())), separators=(",", ":"))
        lines.append(f"{json.dumps(k)}: {body}{',' if i < len(keys) - 1 else ''}")
    lines.append("},")
    lines.append('"divs": {')
    for i, k in enumerate(keys):
        body = json.dumps(dict(sorted((divs.get(k) or {}).items())), separators=(",", ":"))
        lines.append(f"{json.dumps(k)}: {body}{',' if i < len(keys) - 1 else ''}")
    lines.append("}};")
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    # 결과 파일이 올바른 JSON 인지 재검증 후 교체
    with open(tmp, encoding="utf-8") as f:
        s = f.read()
    json.loads(s[s.index("{"):s.rindex("}") + 1])
    os.replace(tmp, OUT)
    print("\n".join(report))
    print("\n[타이밍 핵심 심볼 검증]")
    gspc_last = max(prices["^GSPC"]) if prices.get("^GSPC") else None
    gspc_dt = datetime.date.fromisoformat(gspc_last) if gspc_last else None
    for ts_sym in ("^GSPC", "^NDX", "^VIX", "^VXN"):
        tp = prices.get(ts_sym)
        if not tp:
            print(f"  WARN {ts_sym:6s} 누락 — 오프라인 DB에서 미보유")
            continue
        t_min, t_max = min(tp), max(tp)
        lag_txt = ""
        if gspc_dt and ts_sym in ("^VIX", "^VXN"):
            lag = (gspc_dt - datetime.date.fromisoformat(t_max)).days
            if lag > 5:
                lag_txt = f"  [WARN] ^GSPC 대비 {lag}일 지연"
        print(f"  OK   {ts_sym:6s} {t_min} ~ {t_max}  {len(tp):5d}행{lag_txt}")
    updated = sum(1 for r in report if r.startswith("OK"))
    print(f"\n완료: {OUT}  (기준일 {last}, 갱신 {updated} / 유지 {kept})")


if __name__ == "__main__":
    main()

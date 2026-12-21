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
        return raw_p, {}, 0.0
    # 배당만 / 배당+자본이득 중 Adj Close 역산 오차가 작은 쪽 선택 (교차검증)
    e1 = reconstruct_error(adj, div1, close)
    e2 = reconstruct_error(adj, div2, close) if div2 != div1 else e1
    return (raw_p, div2, e2) if e2 < e1 else (raw_p, div1, e1)


def main():
    old = load_existing()
    old_is_raw = old.get("meta", {}).get("priceType") == "raw"
    prices, divs, report = {}, {}, []
    for sym in SYMBOLS:
        prev_p = old.get("prices", {}).get(sym, {})
        prev_d = old.get("divs", {}).get(sym, {})
        try:
            p, d, err = None, None, None
            for attempt in range(3):
                try:
                    p, d, err = fetch(sym)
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
        except Exception as e:  # noqa: BLE001
            if prev_p:
                first_d = min(prev_p)
                prev_d = {d: v for d, v in prev_d.items() if d >= first_d}
            if prev_p and not old_is_raw and sym not in NO_DIVIDEND:
                prices[sym] = adj_to_raw(prev_p, prev_d)
            else:
                prices[sym] = prev_p
            divs[sym] = prev_d
            report.append(f"KEEP {sym:10s} 기존 데이터 유지 ({e})")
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
    print(f"\n완료: {OUT}  (기준일 {last}, 갱신 {len(report) - kept} / 유지 {kept})")


if __name__ == "__main__":
    main()

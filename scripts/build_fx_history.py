"""fx_history_db.js 생성 스크립트 (미국 연준 H.10 원/달러 일별 고시환율)

사용법:  python scripts/build_fx_history.py
  - FRED DEXKOUS(연준 이사회 H.10, 뉴욕 정오 매입환율)를 받아 저장소 루트의 fx_history_db.js 를 만듭니다. (표준 라이브러리만 사용)
  - Yahoo KRW=X 는 2003-12 이후만 있고, 2003~2014년에는 하루짜리 가짜 급등락(연준 고시 대비 최대 5%)이 많아
    2014년 말까지는 이 파일을 쓰고 2015년부터 Yahoo 를 씁니다. 과거 확정 구간이라 주기적으로 다시 만들 필요는 없습니다.
"""
import csv
import datetime
import io
import json
import os
import urllib.request

URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DEXKOUS&cosd=1984-12-01&coed=2014-12-31"
END = "2014-12-31"


def parse(text):
    """CSV(날짜, 값) → {YYYY-MM: ["DD:환율", ...]}  결측(휴일)은 건너뜀"""
    months, n, last = {}, 0, ""
    for row in list(csv.reader(io.StringIO(text)))[1:]:
        if len(row) < 2 or row[1] in ("", "."):
            continue
        d, v = row[0], float(row[1])
        if d > END or not 300 < v < 3000:
            continue
        months.setdefault(d[:7], []).append(f"{d[8:]}:{v:g}")
        n, last = n + 1, d
    if n < 7000 or last < "2014-12-30":
        raise RuntimeError(f"환율 행 수 이상({n}행, 마지막 {last}) — 기존 파일을 유지합니다.")
    return months, n, last


def main():
    with urllib.request.urlopen(URL, timeout=60) as r:
        months, n, last = parse(r.read().decode("utf-8"))
    db = {
        "meta": {
            "source": "Board of Governors of the Federal Reserve System, H.10 Foreign Exchange Rates "
                      "(South Korean won per U.S. dollar, noon buying rates in New York), via FRED DEXKOUS",
            "end": END, "rows": n, "built": datetime.date.today().isoformat(),
        },
        "months": {k: " ".join(v) for k, v in sorted(months.items())},
    }
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "fx_history_db.js")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("// 자동 생성 파일 — 미국 연준 H.10 원/달러 일별 고시환율 (1984-12 ~ 2014-12)\n")
        f.write("// 재생성: python scripts/build_fx_history.py\n")
        f.write("const FX_HISTORY_DB = " + json.dumps(db, separators=(",", ":")) + ";\n")
    print(f"완료: {path} ({n}일, ~{last})")


if __name__ == "__main__":
    main()

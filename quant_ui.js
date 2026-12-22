/* ============================================================================
 * quant_ui.js — 화면 컨트롤러 v19.2 (quant_engine.js 필요)
 * ========================================================================== */
'use strict';

class ToastNotifier {
  static MAX = 5;
  /** action({ label, onClick })을 주면 알림 안에 버튼을 함께 표시 (예: 되돌리기) */
  static show(message, type = 'info', autoClose = true, action = null) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    while (container.children.length >= this.MAX) container.firstElementChild.remove();
    const toast = document.createElement('div');
    const cls = type === 'error' ? 'bg-rose-900 border-rose-700 text-rose-100'
      : type === 'warning' ? 'bg-amber-900 border-amber-700 text-amber-100'
      : type === 'success' ? 'bg-emerald-900 border-emerald-700 text-emerald-100'
      : 'bg-slate-900 border-slate-700 text-slate-100';
    toast.className = `toast-animate p-3.5 rounded-lg border shadow-xl text-xs flex items-start justify-between gap-2 pointer-events-auto ${cls}`;
    const span = document.createElement('span');
    span.className = 'leading-relaxed whitespace-pre-line';
    span.textContent = message;
    const btn = document.createElement('button');
    btn.className = 'font-bold opacity-70 hover:opacity-100 px-1 text-sm shrink-0';
    btn.setAttribute('aria-label', '알림 닫기');
    btn.textContent = '×';
    btn.addEventListener('click', () => toast.remove());
    if (action && typeof action.onClick === 'function') {
      const act = document.createElement('button');
      act.className = 'font-bold underline underline-offset-2 hover:opacity-80 shrink-0 whitespace-nowrap ml-auto';
      act.textContent = action.label;
      act.addEventListener('click', () => { toast.remove(); action.onClick(); });
      toast.append(span, act, btn);
    } else toast.append(span, btn);
    container.appendChild(toast);
    if (autoClose) {
      const ms = type === 'error' ? 12000 : type === 'warning' ? 10000 : type === 'info' ? 8000 : 5000;
      setTimeout(() => toast.remove(), ms);
    }
  }
}

/* 지표 설명 사전: { title, desc(무엇), formula(계산), guide(해석 기준) } */
const METRIC_INFO = {
  ticker: { title: '종목 / 전략', desc: '개별 자산(100% 보유) 또는 커스텀 믹스 전략입니다. 배지로 실제 데이터/합성 포함 여부와 리밸런싱 주기를 표시합니다.' },
  score: { title: '종합점수 (0~100)', desc: '수익성·하방효율·고통방어·꼬리위험·경로안정성 5개 축을 가중 합산한 점수입니다. 짧은 기간은 표본 보정계수로 감점됩니다. (초과수익·오메가는 원화 무위험금리 한국 CD91/기준금리 기준, ①축은 계좌 현금흐름 기준(XIRR), ②~④축은 전략 자체 기준(TWR)입니다) 다섯 축은 \'수익·효율\'(①·②·⑤, 65%)과 \'위험 방어\'(③·④, 35%) 두 하위점수로 나눠서도 보여 줍니다.', formula: 'Σ(축 원점수/만점 × 가중치) × 100 × 표본보정', guide: '점수의 절대 수준은 검증 기간에 크게 좌우됩니다(같은 SPY도 2000~2010년 약 21점, 2016~2026년 약 71점). 몇 점인지보다 같은 기간 SPY와의 차이로 비교하세요. 그 차이에도 보통 ±10~30점의 표본 오차가 있어, 오차보다 작은 차이는 우열로 읽을 수 없습니다. 🎯 5축 점수 탭을 열면 전략별 오차 범위와 전반·후반 점수를 계산합니다.' },
  investedKrw: { title: '총 원금', desc: '기간 동안 실제로 입금한 금액의 합계입니다 (적립식은 월 적립금 × 개월 수, 스마트 적립식은 증액분 포함).' },
  finalVal: { title: '최종 평가금', desc: '세후 모드: 종료일에 전량 매도했다고 가정하고 매도수수료·국내 거래세·환전 스프레드·양도세(연 250만 원 공제 후 22%)를 뺀 실수령액입니다. 세전 모드: 종료 시점 평가금입니다.' },
  costs: { title: '세금 + 비용', desc: '배당세(미국 15%/국내 15.4%), 양도세, 매매수수료, 환전 스프레드, 거래세, 최종 청산비용의 누적 합계(원)입니다. 아래 작은 글씨는 세금과 비용(수수료·환전)으로 나눈 금액입니다.' },
  xirr: { title: 'XIRR (금액가중 연수익률)', desc: '실제 입금 날짜와 금액, 최종 평가금을 모두 반영한 "내 계좌"의 연복리 수익률입니다. 적립식의 실질 성과를 볼 때 가장 적합합니다.', formula: 'Σ 입금액/(1+r)^t = 최종평가금/(1+r)^T 를 만족하는 r', guide: '같은 기간 SPY의 XIRR과 비교해 보세요.' },
  twrCagr: { title: 'TWR CAGR (시간가중 연성장률)', desc: '입금 시점·금액의 영향을 제거한 전략 자체의 연평균 성장률입니다. 운용 중 수수료·배당세·연말 양도세는 반영하고, 최종 청산세는 제외합니다.', guide: 'XIRR보다 낮다면 하락장에서 많이 산(분할매수 효과) 것이고, 높다면 상승장 고점에서 많이 산 것입니다. 세후 모드의 XIRR은 최종 청산세까지 뺀 값이라 그만큼 TWR보다 낮게 나옵니다(거치식도 같음).' },
  sharpe: { title: '샤프 지수 (Sharpe Ratio)', desc: '감수한 전체 변동성 1단위당 얻은 산술 연평균 초과수익입니다. 원화 수익률과의 통화 일관성을 위해 무위험금리는 한국 CD91/기준금리 연도별 추정치를 사용합니다. 일간 변동성 왜곡 방지를 위해 연말 양도세 일시 차감일은 변동성 계산에서 제외하며, 배당세·수수료는 반영됩니다.', formula: '산술연평균(일간수익률 − 원화 무위험수익률) ÷ 연 변동성', guide: '1.0↑ 매우 우수 · 0.5~1.0 양호 · 0.5 미만 낮음 · 음수는 무위험자산보다 못함. 주식 지수는 장기적으로 0.4~0.6 수준입니다.' },
  sortino: { title: '소티노 지수 (Sortino Ratio)', desc: '샤프 지수와 비슷하지만 원화 무위험수익률(한국 CD91/기준금리) 미만의 하락 변동성만 위험으로 봅니다. 급등이 잦은 자산이 샤프에서 억울하게 감점되는 문제를 보완하며, 극단값은 ±10으로 제한됩니다.', formula: '산술연평균(일간수익률 − 원화 무위험수익률) ÷ 연 하방편차', guide: '1.5↑ 우수 · 1.0 전후 양호 · 0.5 미만 낮음. 일반적으로 샤프의 1.3~1.5배 정도로 나옵니다.' },
  treynor: { title: '트레이너 지수 (Treynor Ratio)', desc: '시장위험(베타) 1단위당 얻은 연 초과수익(%p)입니다. 원화 무위험금리(한국 CD91/기준금리)를 사용하며, 기준 시장은 원화로 환산한 S&P 500(SPY)입니다.', formula: '(연 수익률 − 원화 무위험수익률) ÷ 베타(SPY 대비)', guide: '같은 기간 SPY의 트레이너 값보다 높으면 시장위험 대비 효율이 좋습니다. 베타가 0.1 이하(채권·금·인버스 등)면 왜곡 방지를 위해 -로 표시합니다.' },
  omega: { title: '오메가 비율 (Omega Ratio)', desc: '0%를 기준으로 상승한 날의 이익 합계를 하락한 날의 손실 합계로 나눈 값입니다. 분포의 비대칭(꼬리)까지 모두 반영합니다. (표시값은 0% 기준, 종합점수 산출 시는 원화 무위험수익률 초과 기준)', formula: 'Σ(일간 이익) ÷ Σ(일간 손실)', guide: '1보다 크면 이익이 손실보다 큽니다. 일간 기준이라 1.05~1.20 범위가 흔하며, 1.10↑이면 우수합니다.' },
  painRatio: { title: '페인 비율 (Pain Ratio)', desc: '투자 기간 내내 겪은 평균 낙폭(Pain Index) 대비 원화 무위험금리(한국 CD91/기준금리) 초과수익입니다. 깊이뿐 아니라 "물려 있던 기간"의 고통을 반영합니다.', formula: '(TWR CAGR − 원화 무위험수익률) ÷ 평균 낙폭(%)', guide: '1.0↑ 양호 · 2.0↑ 우수 · 0.5 미만이면 고통에 비해 보상이 작습니다.' },
  trackingError: { title: '추종오차 (Tracking Error)', desc: '원화 환산 S&P 500(SPY)과의 일간 수익률 차이가 얼마나 들쭉날쭉한지를 연 표준편차로 나타낸 값입니다.', formula: '연 표준편차(전략 수익률 − SPY 수익률)', guide: '0~3% 지수와 거의 동일 · 5~10% 적극적 · 15%↑ 지수와 전혀 다른 움직임(레버리지·개별주·채권 등).' },
  informationRatio: { title: '정보비율 (Information Ratio)', desc: '세전 SPY(원화 총수익) 대비 초과수익을 추종오차로 나눈 값으로, "시장과 다르게 움직여서 얻은 보상이 꾸준한가"를 봅니다. 추종오차가 아주 작은 유사 지수 ETF의 과대 계산을 막기 위해 분모에 최소 1.0% 하한을 둡니다.', formula: '(전략 산술연수익 − 세전 SPY 연수익) ÷ max(추종오차, 1.0%)', guide: '0.5↑ 우수 · 0~0.5 보통 · 음수면 SPY보다 못한 성과입니다. (세후 모드의 SPY 본인은 배당세·수수료 차이로 소폭 음수가 표시됩니다.)' },
  ulcerIndex: { title: 'Ulcer 지수 (마음 고통 지수)', desc: '고점 대비 낙폭을 제곱해 평균낸 뒤 제곱근을 취한 값입니다. 깊고 오래 지속된 하락일수록 크게 반영합니다.', formula: '√(평균(낙폭%²))', guide: '5 이하 낮음 · 5~10 보통 · 10~20 높음 · 20↑ 매우 고통스러운 경로(레버리지·개별주).' },
  cvar95: { title: 'CVaR 95% (조건부 최대손실)', desc: '가장 나빴던 하위 5% 거래일들의 평균 일간 손실률입니다. 폭락장에서 하루에 평균 얼마나 잃는지를 보여줍니다.', formula: '하위 5% 일간 수익률의 평균 (부호 반전)', guide: '작을수록 좋습니다. S&P 500은 대략 2.5~3.5%, 3배 레버리지는 7~10% 수준입니다.' },
  twrMdd: { title: 'MDD (최대 낙폭)', desc: '기간 중 고점에서 저점까지 가장 크게 하락한 비율입니다. 입금 효과를 제거한 시간가중(TWR) 기준이라 적립식에서도 전략 자체의 하락폭을 보여줍니다.', formula: '최소(TWR ÷ 직전 최고 TWR − 1)', guide: '-20% 이내 방어적 · -30~-50% 주식형 일반 · -50% 초과는 회복에 오랜 시간이 필요합니다(-50%는 +100%가 되어야 원금).' },
  ffAlpha: { title: '알파 (연환산)', desc: '시장·규모·가치·수익성·투자·모멘텀 6개 팩터로 설명되지 않는 연 초과수익입니다. 달러 기준 수익률로 회귀해 환율 효과를 제외했습니다.', guide: '별표(*~***)가 붙어야 통계적으로 의미가 있습니다. t값 절대값 2 이상이면 우연일 가능성이 낮습니다.' },
  ffMkt: { title: 'MKT 베타 (시장)', desc: '미국 전체 주식시장 초과수익에 대한 민감도입니다.', guide: '1.0 시장과 동일 · 1 초과 시장보다 크게 움직임(레버리지 3배 ≈ 3) · 0 근처 시장과 무관(채권·금) · 음수 반대(인버스).' },
  ffSmb: { title: 'SMB (규모 팩터)', desc: 'Small Minus Big — 소형주가 대형주보다 오를 때 이익을 보는 정도입니다.', guide: '+ 소형주 성향(IWM 등) · − 대형주 성향(나스닥 100·메가캡).' },
  ffHml: { title: 'HML (가치 팩터)', desc: 'High Minus Low — 저평가(가치)주가 성장주보다 오를 때 이익을 보는 정도입니다.', guide: '+ 가치주 성향(배당·금융·에너지) · − 성장주 성향(기술주).' },
  ffRmw: { title: 'RMW (수익성 팩터)', desc: 'Robust Minus Weak — 수익성이 높은 기업이 낮은 기업보다 오를 때 이익을 보는 정도입니다.', guide: '+ 우량·고수익성 기업 성향 · − 적자·저수익 기업 성향.' },
  ffCma: { title: 'CMA (투자 팩터)', desc: 'Conservative Minus Aggressive — 설비투자를 보수적으로 하는 기업이 공격적으로 확장하는 기업보다 오를 때 이익을 보는 정도입니다.', guide: '+ 보수적 기업 성향(필수소비재·유틸리티) · − 공격적 확장 기업 성향(고성장 기술주).' },
  ffMom: { title: 'MOM (모멘텀 팩터)', desc: '최근 12개월(직전 1개월 제외) 많이 오른 주식이 계속 오를 때 이익을 보는 정도입니다 (Carhart 모멘텀).', guide: '+ 추세 추종(SPMO ≈ 0.3) · 0 중립 · − 역추세(낙폭과대주) 성향.' },
  ffR2: { title: 'R² (결정계수)', desc: '6개 팩터가 해당 자산의 일간 수익률 변동을 설명하는 비율입니다.', guide: '0.9↑ 팩터로 거의 설명됨(지수 ETF) · 0.5~0.9 보통 · 0.5 미만이면 개별 요인이 커서 알파·베타 해석을 신중히 하세요.' },
  ffModel: { title: '회귀 모델', desc: 'FF5_MOM: Kenneth R. French 공식 일간 팩터(5팩터 + 모멘텀, 달러 기준 미국 T-Bill 무위험금리 사용)로 회귀. PROXY: 팩터 파일이 없을 때 SPY·IWM·SCHD로 만든 대리 3팩터. n은 회귀에 쓰인 거래일 수입니다.', guide: '표준오차는 자기상관·이분산을 보정한 Newey-West 방식입니다.' },
  timingScore: { title: '시장 상태 점수 (0~100)', desc: '지금 시장이 과열 쪽인지 조정·공포 쪽인지를 나타내는 점수이며, 앞으로의 수익을 예측하는 점수가 아닙니다(점수와 이후 1년 수익의 관계는 통계적으로 확인되지 않았습니다). S&P 500(^GSPC)과 나스닥 100(^NDX)을 50:50으로 통합해 5개 축(① 이평선 이격·추세 25% · ② 변동성 충격(EWMA 21/252) 20% · ③ 일·주간 RSI/볼린저 20% · ④ 52주 낙폭·12개월 사이클 20% · ⑤ 양대 지수 동조성 15%)을 연속형 가중치·인과적 EMA 평활로 합산한 점수입니다. 과거 통계는 과거 장기 사후 표본(1986~)의 배당 추정치 포함 총수익 기준 사후(표본 내, In-Sample) 검증 결과입니다.', formula: '72↑ 공포·급락 · 60~72 조정·눌림목 · 47~60 평상(중립) · 35~47 과열·약세 진행 · <35 극단 과열·구조적 약세 (국면 이름이며 투입 권유가 아님)', guide: '임계값 절벽을 제거해 하루 만에 점수가 급변하는 착시를 방지했습니다. 등급은 72/60/47/35 경계를 2점 넘어서야 바뀌게 완충을 두었습니다(1986년 이후 연 12회 안팎 변경, 완충이 없으면 약 20회). 판정 상자의 \'최근 20거래일 중 같은 등급 일수\'와 등급이 바뀌는 점수까지의 거리를 함께 보세요. 앞으로 3개월의 하락 위험은 이 점수가 아니라 변동성 수준으로 만든 \'3개월 하락 위험\' 눈금에서 확인하세요. 워크포워드 외표본 검증이 아닌 사후(표본 내) 검증이므로 보조 참고용으로 활용하세요. 등급의 통계적 근거(1년 창 겹침과 다중검정을 보정한 검정)는 \'사후 검증\' 탭 상단에 표시됩니다.' },
  timingVixVxn: { title: 'VIX · VXN (공포지수)', desc: 'VIX는 S&P 500, VXN은 나스닥 100의 향후 30일 내재 변동성(옵션 공포지수)입니다. 오프라인 DB나 수신값이 없을 때는 EWMA 21일 실현변동성 기반 보정 근사치를 표시합니다.', guide: '상단 "최신 시세·보조 VIX/VXN 갱신" 버튼으로 보조 지수 표시를 갱신할 수 있으며, 통합 점수 계산은 시대 간 일관성을 위해 EWMA 변동성 충격비율을 사용합니다.' },
  timingVolRatio: { title: '변동성 충격비율 (EWMA 21 ÷ 252)', desc: '최근 단기(EWMA 21거래일) 연환산 변동성을 장기(EWMA 252거래일) 변동성으로 나눈 값입니다. 지수 가중(EWMA)을 적용해 단순 21일 창에서 급락일이 빠져나갈 때 발생하는 착시 급락을 제거했습니다.', formula: 'EWMA 21거래일 실현변동성 ÷ EWMA 252거래일 실현변동성', guide: '하락·조정 동반 상태에서 1.45배↑ 급성 공포충격 · 0.72배 미만 & 저변동은 안일함(추격 경계). 과거 장기 사후 표본(1986~) 기준으로 참고하세요.' },
  timingRsi: { title: '일 · 주간 RSI & 볼린저 위치', desc: '일간 RSI(14)는 단기 과매도/과열을, 주간 RSI(14주 상당, 5일 변화 Wilder 70일 평활)는 중기 사이클을 측정합니다. 볼린저 위치는 20일 중심선 기준(-1 하단 / +1 상단)입니다.', guide: '주간 RSI < 38 구간은 사후(표본 내) 집계에서 이후 1년 평균 수익이 높은 편이었지만, 1년 창이 겹치는 집계라 겹침을 보정한 검정으로 확인된 신호는 아닙니다.' }
};

/* 지표 설명 말풍선 */
class InfoPopover {
  static el = null;
  static anchor = null;

  static init() {
    // 캡처 단계에서 가로채 정렬 클릭(th onclick)과 겹치지 않게 함
    document.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-info]');
      if (btn) {
        ev.preventDefault();
        ev.stopPropagation();
        if (this.anchor === btn) this.hide(); else this.show(btn);
        return;
      }
      if (this.el && !this.el.contains(ev.target)) this.hide();
    }, true);
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') this.hide(); });
    window.addEventListener('resize', () => this.reposition());
    document.addEventListener('scroll', () => this.reposition(), true);
  }

  /** 스크롤/리사이즈 시 버튼을 따라 이동, 버튼이 화면 밖이면 닫기 */
  static reposition() {
    if (!this.el || !this.anchor) return;
    if (!document.body.contains(this.anchor)) { this.hide(); return; }
    const r = this.anchor.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) { this.hide(); return; }
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8);
    let top = r.bottom + 8;
    if (top + h > vh - 8) top = Math.max(8, r.top - h - 8);
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  static show(btn) {
    const info = METRIC_INFO[btn.dataset.info];
    if (!info) return;
    this.hide();
    const esc = QuantUtils.escapeHTML;
    const el = document.createElement('div');
    el.id = 'infoPopover';
    el.setAttribute('role', 'tooltip');
    el.className = 'bg-slate-900 border border-emerald-600/60 rounded-xl shadow-2xl p-3 text-[11px] text-slate-300 leading-relaxed space-y-1.5 whitespace-normal';
    el.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <span class="font-bold text-emerald-400 text-xs">${esc(info.title)}</span>
        <button class="text-slate-500 hover:text-slate-200 text-sm leading-none" aria-label="설명 닫기" data-close>×</button>
      </div>
      <p>${esc(info.desc)}</p>
      ${info.formula ? `<p class="font-num text-[10px] bg-slate-950 border border-slate-800 rounded px-2 py-1 text-cyan-300">${esc(info.formula)}</p>` : ''}
      ${info.guide ? `<p class="text-amber-200/90"><span class="font-bold text-amber-400">해석 기준</span> · ${esc(info.guide)}</p>` : ''}`;
    el.querySelector('[data-close]').addEventListener('click', (e) => { e.stopPropagation(); this.hide(); });
    document.body.appendChild(el);
    this.el = el;
    this.anchor = btn;
    this.reposition();
  }

  static hide() {
    if (this.el) this.el.remove();
    this.el = null;
    this.anchor = null;
  }
}

/* 커스텀 믹스 저장소: 모든 변경은 mutate() 를 통해 → 저장 + 렌더 */
class MixStore {
  static KEY = 'quant_custom_mixes_v16';
  static LEGACY_KEYS = ['quant_custom_mixes_v15_0'];
  static FREQS = ['none', 'monthly', 'quarterly', 'semiannual', 'yearly'];
  static FREQ_LABEL = { none: '리밸런싱 안 함', monthly: '매월', quarterly: '분기 (1·4·7·10월)', semiannual: '반기 (1·7월)', yearly: '매년 (1월)' };
  static MAX = 10;
  static list = [];

  static newId() { return 'mix_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /** 양(+)의 비중만 합계 totalUnits 정수 단위로 비례 배분 (최대 잔여 방식, 0 이하 비중은 0) */
  static normalizeUnits(alloc, totalUnits = 1000) {
    const pos = Object.entries(alloc).map(([t, w]) => [t, Number(w) || 0]).filter(([, w]) => w > 0);
    const sum = pos.reduce((a, [, w]) => a + w, 0);
    const out = {};
    if (!(sum > 0)) return out;
    const rows = pos.map(([t, w]) => { const raw = (w / sum) * totalUnits; const fl = Math.floor(raw + 1e-9); return { t, w, fl, frac: raw - fl }; });
    let left = totalUnits - rows.reduce((a, r) => a + r.fl, 0);
    rows.slice().sort((a, b) => (b.frac - a.frac) || (b.w - a.w)).forEach(r => { if (left > 0) { r.fl++; left--; } });
    rows.forEach(r => { out[r.t] = r.fl; });
    return out;
  }

  static sanitize(m, usedIds = new Set()) {
    if (!m || typeof m !== 'object') return null;
    const alloc = {};
    if (m.allocations && typeof m.allocations === 'object') {
      for (const [t, w] of Object.entries(m.allocations)) {
        if (!Object.prototype.hasOwnProperty.call(TICKER_UNIVERSE, t)) continue;
        const v = Number(w);
        if (isFinite(v) && v >= 0 && v <= 100) alloc[t] = Math.round(v * 10) / 10;
      }
    }
    const RESERVED_IDS = ['__proto__', 'constructor', 'prototype'];
    let id = (typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.id) && !RESERVED_IDS.includes(m.id)) ? m.id : this.newId();
    if (usedIds.has(id)) id = this.newId();
    usedIds.add(id);
    return {
      id,
      name: String(m.name ?? '').trim().slice(0, 60) || '이름 없는 전략',
      enabled: m.enabled !== false,
      rebalanceFreq: this.FREQS.includes(m.rebalanceFreq) ? m.rebalanceFreq : 'yearly',
      allocations: alloc
    };
  }

  static load() {
    let raw = null;
    try {
      raw = localStorage.getItem(this.KEY);
      if (!raw) for (const k of this.LEGACY_KEYS) { raw = localStorage.getItem(k); if (raw) break; }
    } catch { raw = null; }
    let arr = null;
    try { arr = raw ? JSON.parse(raw) : null; } catch { arr = null; }
    const emptiedByUser = Array.isArray(arr) && arr.length === 0; // 믹스를 모두 지운 상태는 새로고침 뒤에도 유지
    const used = new Set();
    this.list = (Array.isArray(arr) ? arr : []).map(m => this.sanitize(m, used)).filter(Boolean).slice(0, this.MAX);
    if (this.list.length === 0 && !emptiedByUser) {
      this.list = [this.sanitize({ name: '👑 골든 듀오 (SPMO 70 + QQQM 30)', allocations: { SPMO: 70, QQQM: 30 }, rebalanceFreq: 'yearly' })];
    }
    this.save();
  }

  static save() {
    try { localStorage.setItem(this.KEY, JSON.stringify(this.list)); } catch (e) { console.warn('[MixStore] 저장 실패', e); }
  }

  static find(id) { return this.list.find(m => m.id === id) || null; }

  static mutate(fn, { rerender = true } = {}) {
    fn(this.list);
    this.save();
    if (rerender) UIController.renderCustomMixes();
  }
}

class UIController {
  static selectedTickers = ['SPMO', 'QQQM', 'SPY', 'VOO'];
  static chartInstance = null;
  static activeTab = 'portfolio';
  static currentResults = null;
  /** 종합점수 비교 기준(같은 조건의 SPY 100%) 결과 / 전반·후반 점수를 다시 계산하는 데 필요한 마지막 실행의 입력 */
  static baseline = null;
  static runInputs = null;
  static currentDates = [];
  static selectedMcTicker = null;
  static sortField = 'score';
  static sortOrder = 'desc';
  static runToken = 0;
  static optToken = 0;
  static autoRunTimer = null;
  static _progressTimer = null;
  static timingData = null;
  static timingToken = 0;
  static timingTab = 'indicators';
  static timingChartRange = '10y';
  static timingChartInstance = null;
  static hideSynthetic = false;

  /** '실데이터만 보기' 필터를 적용한 결과 (상위 카드·FF 표·성과표·차트·CSV 공통) */
  static filterResults(results) {
    if (!results || !this.hideSynthetic) return results;
    const out = {};
    Object.entries(results).forEach(([k, r]) => { if ((r.synthRatio || 0) < 0.005) out[k] = r; });
    return out;
  }

  static visibleResults() {
    return this.filterResults(this.currentResults);
  }

  static toggleSyntheticFilter(checked) {
    this.hideSynthetic = !!checked;
    if (this.currentResults) this.renderDashboard(this.currentResults, !!this.currentConfig?.taxEnabled);
  }

  static SYNTH_METHOD_LABEL = { index_tracking: '지수 추종', leveraged: '레버리지 수식', bond_duration: '듀레이션 모델', factor: '팩터 회귀', proxy_index: '유사 지수 대체' };

  /** 모델 추정 백필 구간 설명 (예: "팩터 회귀 59%") */
  static modelSynthDesc(r) {
    return Object.entries(r.synthByMethod || {})
      .filter(([m, v]) => m !== 'index_tracking' && v > 0.005)
      .map(([m, v]) => `${this.SYNTH_METHOD_LABEL[m] || m} ${Math.round(v * 100)}%`).join(' · ');
  }

  /** 모델 추정 백필이 없어지는 첫 시작 월 (모델 추정 자산의 실데이터 시작 다음 달) */
  static modelFreeStart(r) {
    const ds = (r.synthMeta || []).filter(m => m.method !== 'index_tracking').map(m => m.realDate).filter(Boolean).sort();
    if (!ds.length) return null;
    let [y, m] = ds[ds.length - 1].split('-').map(Number);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    return `${y}-${String(m).padStart(2, '0')}`;
  }

  /** 순위 대상(실데이터·지수 추종 백필) 먼저, 모델 추정 포함 결과는 뒤로 분리 */
  static splitByRank(list) {
    return { ranked: list.filter(r => r.rankEligible !== false), unranked: list.filter(r => r.rankEligible === false) };
  }

  /**
   * 선언형 이벤트 위임 — index.html 의 인라인 on* 핸들러를 data-on-click / data-on-change / data-on-key 로 대체해
   * CSP script-src 에서 'unsafe-inline' 을 제거할 수 있게 함.
   *  data-on-click="a,b"  : UIController.a(arg) 후 UIController.b()
   *  data-arg="x"         : 첫 메서드 인자 ("true"/"false" 는 불리언)
   *  data-pass="checked"  : 요소의 checked 값 전달, "event": 이벤트 객체 전달
   *  data-on-key="a"      : role=button 요소에서 Enter/Space 로 실행
   */
  static bindDeclarativeEvents() {
    if (this._declBound) return;
    this._declBound = true;
    const parseArg = (v) => (v === 'true' ? true : v === 'false' ? false : v);
    const invoke = (el, attr, ev) => {
      const names = (el.getAttribute(attr) || '').split(',').map(x => x.trim()).filter(Boolean);
      names.forEach((name, idx) => {
        const fn = this[name];
        if (typeof fn !== 'function') { console.warn('[UI] 알 수 없는 동작:', name); return; }
        let args = [];
        if (idx === 0) {
          const pass = el.dataset.pass;
          if (pass === 'checked') args = [el.checked];
          else if (pass === 'event') args = [ev];
          else if (el.dataset.arg !== undefined) args = [parseArg(el.dataset.arg)];
        }
        fn.apply(this, args);
      });
    };
    document.addEventListener('click', (ev) => {
      const el = ev.target.closest('[data-on-click]');
      if (el && !el.disabled) invoke(el, 'data-on-click', ev);
    });
    document.addEventListener('change', (ev) => {
      const el = ev.target.closest('[data-on-change]');
      if (el) invoke(el, 'data-on-change', ev);
      this.updateStaleHint();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const el = ev.target.closest('[data-on-key]');
      if (!el || el !== ev.target) return;
      ev.preventDefault();
      invoke(el, 'data-on-key', ev);
    });
  }

  /* ------------------------------------------------------------ 초기화 */
  static init() {
    this.bindDeclarativeEvents();
    this.setupDateLimits();
    this.updatePeriodPresetHighlight();
    InfoPopover.init();
    MixStore.load();
    this.bindMixEvents();
    this.bindModalEvents();
    this.renderCustomMixes();
    // 새로고침 시 브라우저가 복원한 '실데이터만 보기' 체크 상태를 내부 상태와 일치시킴
    this.hideSynthetic = !!document.getElementById('hideSyntheticFilter')?.checked;
    this.onInvestModeChange();
    this.onTaxModeChange();
    this.updateActiveChips();
    this.updateFactorBadge();
    this.refreshMarketTiming(false).then(() => this.autoRefreshTimingIfStale());
    this.runBacktest();
  }

  /** 로드 시 타이밍 기준일이 최근 미국 마감보다 늦으면 한 번만 최근 시세를 자동 보충 (백테스트 종목 구성과 무관하게) */
  static async autoRefreshTimingIfStale() {
    const d = this.timingData;
    if (this._timingAutoTried || !d?.available || !(d.staleTradingDays > 0)) return;
    this._timingAutoTried = true;
    await this.refreshMarketTiming('auto');
  }

  static getCurrentYearMonth() {
    if (typeof MarketDataFetcher !== 'undefined' && typeof MarketDataFetcher.maxAvailableYearMonth === 'function') {
      return MarketDataFetcher.maxAvailableYearMonth();
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }

  static setupDateLimits() {
    const ym = this.getCurrentYearMonth();
    const s = document.getElementById('startMonth'), e = document.getElementById('endMonth');
    if (s) s.max = ym;
    if (e) { e.max = ym; if (!e.value || e.value > ym) e.value = ym; }
  }

  static updateFactorBadge() {
    const badge = document.getElementById('ffDataModeBadge');
    if (!badge) return;
    const meta = FactorData.meta();
    if (meta) {
      badge.textContent = `✅ Kenneth R. French 공식 일간 팩터 (FF5 ~${meta.ffLast}, MOM ~${meta.momLast})`;
      badge.className = 'text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-800 px-2 py-0.5 rounded font-semibold';
    } else {
      badge.textContent = '⚠️ quant_factor_db.js 미로드 — ETF 대리 팩터 모델 사용';
      badge.className = 'text-[10px] bg-amber-950 text-amber-300 border border-amber-800 px-2 py-0.5 rounded font-semibold';
    }
  }

  /* ------------------------------------------------------------ 입력 */
  static toggleBeginnerGuide() {
    const g = document.getElementById('beginnerGuideContent');
    const icon = document.getElementById('guideToggleIcon');
    if (!g) return;
    g.classList.toggle('hidden');
    if (icon) icon.textContent = g.classList.contains('hidden') ? '▼ 열기' : '▲ 접기';
  }

  static onInvestModeChange() {
    const mode = document.getElementById('investMode')?.value || 'dca';
    document.getElementById('panelDCA')?.classList.toggle('hidden', mode !== 'dca');
    document.getElementById('panelLumpSum')?.classList.toggle('hidden', mode !== 'lumpSum');
    document.getElementById('panelDynamicDCA')?.classList.toggle('hidden', mode !== 'dynamicDCA');
  }

  static onTaxModeChange() {
    const isTax = document.getElementById('taxMode')?.value === 'fifo';
    const wrap = document.getElementById('taxHarvestWrap');
    const chk = document.getElementById('taxHarvestToggle');
    if (wrap) wrap.classList.toggle('opacity-50', !isTax);
    if (chk) chk.disabled = !isTax;
  }

  static readNumber(id, { min = 0, max = Infinity, fallback = 0, label = '' } = {}) {
    const el = document.getElementById(id);
    const v = Number(el?.value);
    if (!isFinite(v) || v < min || v > max) {
      throw new Error(`${label || id} 값이 올바르지 않습니다 (허용 범위: ${min.toLocaleString()} ~ ${max === Infinity ? '∞' : max.toLocaleString()})`);
    }
    return v ?? fallback;
  }

  static readConfig() {
    const mode = document.getElementById('investMode').value;
    const ic = { mode };
    if (mode === 'dca') ic.monthlyKrw = this.readNumber('monthlyKrw', { min: 10000, max: 1e10, label: '월 적립금' });
    if (mode === 'lumpSum') { ic.lumpSumKrw = this.readNumber('lumpSumKrw', { min: 10000, max: 1e13, label: '초기 거치 원금' }); ic.monthlyKrw = 0; }
    if (mode === 'dynamicDCA') {
      ic.monthlyKrw = this.readNumber('smartMonthlyKrw', { min: 10000, max: 1e10, label: '기본 월 적립금' });
      ic.smartDrop1 = this.readNumber('smartDrop1', { min: 1, max: 90, label: '1차 하락 기준' }) / 100;
      ic.smartMult1 = this.readNumber('smartMult1', { min: 1, max: 10, label: '1차 매수 배율' });
      ic.smartDrop2 = this.readNumber('smartDrop2', { min: 1, max: 95, label: '2차 하락 기준' }) / 100;
      ic.smartMult2 = this.readNumber('smartMult2', { min: 1, max: 20, label: '2차 매수 배율' });
      if (ic.smartDrop2 <= ic.smartDrop1) throw new Error('2차 하락 기준은 1차 하락 기준보다 커야 합니다.');
      if (ic.smartMult2 < ic.smartMult1) throw new Error('2차 매수 배율은 1차 매수 배율 이상이어야 합니다 (더 깊은 하락에서 더 적게 사는 설정).');
    }
    return {
      investConfig: ic,
      fxSpread: parseFloat(document.getElementById('fxSpread').value),
      brokerFee: parseFloat(document.getElementById('brokerFee').value),
      taxEnabled: document.getElementById('taxMode').value === 'fifo',
      taxHarvest: document.getElementById('taxHarvestToggle')?.checked !== false
    };
  }

  /** 기간 프리셋별 시작 월 (종료 월은 모두 최신 가용 월) */
  static periodPresetMap(ym = this.getCurrentYearMonth()) {
    const [y, m] = ym.split('-');
    return { '3y': `${+y - 3}-${m}`, '5y': `${+y - 5}-${m}`, '10y': `${+y - 10}-${m}`, '2000': '2000-01', '2008': '2008-01', 'all': '1985-01' };
  }

  /** 현재 시작·종료 월과 정확히 일치하는 프리셋 키 (직접 입력한 기간이면 null) */
  static activePeriodPreset() {
    const s = document.getElementById('startMonth')?.value || '', e = document.getElementById('endMonth')?.value || '';
    const ym = this.getCurrentYearMonth();
    if (e !== ym) return null;
    const map = this.periodPresetMap(ym);
    return Object.keys(map).find(k => map[k] === s) || null;
  }

  /** 프리셋 버튼 강조를 실제 입력된 기간에 맞춤 — 직접 입력해 어느 프리셋과도 다르면 모두 해제 */
  static updatePeriodPresetHighlight() {
    const act = this.activePeriodPreset();
    const ON = 'bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 text-[11px] px-2.5 py-1 rounded-lg border border-emerald-700/60 font-bold';
    const OFF = 'bg-slate-800/90 hover:bg-slate-700 text-slate-300 text-[11px] px-2.5 py-1 rounded-lg border border-slate-700';
    document.querySelectorAll('[data-period-preset]').forEach(b => {
      const on = b.dataset.periodPreset === act;
      b.className = on ? ON : OFF;
      if (b.setAttribute) b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    return act;
  }

  static setPeriodPreset(key) {
    const s = document.getElementById('startMonth'), e = document.getElementById('endMonth');
    if (!s || !e) return;
    const ym = this.getCurrentYearMonth();
    e.value = ym;
    s.value = this.periodPresetMap(ym)[key] || s.value;
    this.onDateChange();
    ToastNotifier.show(`⏱️ 기간 프리셋: ${s.value} ~ ${e.value}`, 'success');
    this.runBacktest();
  }

  static isStaticallyUnavailable(ticker, startMonth) {
    return DataAvailability.isStaticallyUnavailable(ticker, startMonth);
  }

  static validateDateRange() {
    const sEl = document.getElementById('startMonth');
    const eEl = document.getElementById('endMonth');
    const startMonth = sEl?.value || '';
    const endMonth = eEl?.value || '';
    const currentYM = this.getCurrentYearMonth();
    if (!/^\d{4}-\d{2}$/.test(startMonth) || !/^\d{4}-\d{2}$/.test(endMonth)) {
      throw new Error('시작 월과 종료 월을 YYYY-MM 형식으로 입력하세요.');
    }
    if (startMonth < '1985-01') {
      if (sEl) sEl.value = '1985-01';
      throw new Error('시작 월은 1985-01 이후여야 합니다.');
    }
    if (endMonth > currentYM) {
      if (eEl) eEl.value = currentYM;
      throw new Error(`종료 월은 현재 월(${currentYM})을 넘을 수 없습니다.`);
    }
    if (startMonth > endMonth) {
      throw new Error('종료 월은 시작 월과 같거나 이후여야 합니다.');
    }
    return { startMonth, endMonth };
  }

  static onDateChange() {
    const s = document.getElementById('startMonth'), e = document.getElementById('endMonth');
    if (!s || !e) return;
    const ym = this.getCurrentYearMonth();
    const minYM = '1985-01';
    if (/^\d{4}-\d{2}$/.test(s.value)) {
      if (s.value < minYM) s.value = minYM;
      else if (s.value > ym) s.value = ym;
    }
    if (/^\d{4}-\d{2}$/.test(e.value)) {
      if (e.value < minYM) e.value = minYM;
      else if (e.value > ym) e.value = ym;
    }
    if (s.value && e.value && s.value > e.value) e.value = s.value;
    this.updatePeriodPresetHighlight();
    const removed = this.selectedTickers.filter(t => this.isStaticallyUnavailable(t, s.value));
    if (removed.length) {
      this.selectedTickers = this.selectedTickers.filter(t => !removed.includes(t));
      ToastNotifier.show(`⚠️ 시작월(${s.value}) 이전 데이터가 없는 종목을 선택 해제했습니다: ${removed.join(', ')}`, 'info');
    }
    this.updateActiveChips();
    this.renderModalCheckboxes();
    this.renderCustomMixes();
  }

  /* ------------------------------------------------------------ 개별 자산 모달 */
  static toggleModal() {
    const modal = document.getElementById('assetModal');
    if (!modal) return;
    modal.classList.toggle('hidden');
    if (!modal.classList.contains('hidden')) this.renderModalCheckboxes();
  }

  static bindModalEvents() {
    const grid = document.getElementById('modalCheckboxGrid');
    grid?.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t && t.matches('input[type="checkbox"][data-ticker]')) this.toggleTicker(t.dataset.ticker);
    });
    document.getElementById('activeChips')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-remove-ticker]');
      if (b) { this.toggleTicker(b.dataset.removeTicker); this.runBacktest(); }
    });
    const assetModal = document.getElementById('assetModal');
    assetModal?.addEventListener('click', (ev) => { if (ev.target === assetModal) this.toggleModal(); });
    const aiModal = document.getElementById('aiOptimizerModal');
    aiModal?.addEventListener('click', (ev) => { if (ev.target === aiModal) this.closeAIOptimizerModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (aiModal && !aiModal.classList.contains('hidden')) this.closeAIOptimizerModal();
      else if (assetModal && !assetModal.classList.contains('hidden')) this.toggleModal();
    });
  }

  static renderModalCheckboxes() {
    const grid = document.getElementById('modalCheckboxGrid');
    if (!grid) return;
    const start = document.getElementById('startMonth')?.value || '2000-01';
    const frag = document.createDocumentFragment();
    for (const [ticker, item] of Object.entries(TICKER_UNIVERSE)) {
      const checked = this.selectedTickers.includes(ticker);
      const minDate = item.allowBackfill ? (item.backfillMinDate || '1985-01') : item.inceptDate;
      const unavailable = start < minDate;
      const label = document.createElement('label');
      label.className = `flex items-center gap-2 p-2 rounded border transition ${unavailable
        ? 'bg-slate-950/50 border-rose-950/60 text-slate-600 opacity-60 cursor-not-allowed'
        : checked ? 'bg-emerald-950/60 border-emerald-500/80 text-emerald-300 cursor-pointer'
        : 'bg-slate-950 border-slate-800 text-slate-500 hover:border-slate-700 cursor-pointer'}`;
      let tag;
      if (unavailable) tag = `<span class="text-[9px] bg-rose-950 text-rose-300 border border-rose-800 px-1 rounded font-bold">🚫 ${QuantUtils.escapeHTML(minDate)}~</span>`;
      else if (start < item.inceptDate) tag = `<span class="text-[9px] bg-cyan-950 text-cyan-300 border border-cyan-800 px-1 rounded font-semibold">합성 (실데이터 ${QuantUtils.escapeHTML(item.inceptDate)}~)</span>`;
      else tag = `<span class="text-[9px] bg-emerald-950 text-emerald-300 border border-emerald-800 px-1 rounded font-semibold whitespace-nowrap">실데이터</span>`;
      label.innerHTML = `
        <input type="checkbox" data-ticker="${QuantUtils.escapeHTML(ticker)}" ${checked ? 'checked' : ''} ${unavailable ? 'disabled' : ''} class="accent-emerald-500 disabled:opacity-30">
        <div class="min-w-0 w-full">
          <div class="flex items-center justify-between gap-x-1 gap-y-0.5 flex-wrap">
            <span class="font-bold ${unavailable ? 'text-slate-500 line-through' : 'text-slate-200'} whitespace-nowrap">${QuantUtils.escapeHTML(ticker)}</span>${tag}
          </div>
          <span class="text-[10px] text-slate-500 truncate block">${QuantUtils.escapeHTML(item.name)}</span>
        </div>`;
      frag.appendChild(label);
    }
    grid.innerHTML = '';
    grid.appendChild(frag);
  }

  static toggleTicker(ticker) {
    const start = document.getElementById('startMonth')?.value || '2000-01';
    if (!this.selectedTickers.includes(ticker) && this.isStaticallyUnavailable(ticker, start)) {
      ToastNotifier.show(`🚫 ${ticker}는 현재 시작월(${start})에서 선택할 수 없습니다.`, 'error');
      this.renderModalCheckboxes();
      return;
    }
    const i = this.selectedTickers.indexOf(ticker);
    if (i > -1) this.selectedTickers.splice(i, 1); else this.selectedTickers.push(ticker);
    this.renderModalCheckboxes();
    this.updateActiveChips();
  }

  static selectAll(status) {
    const start = document.getElementById('startMonth')?.value || '2000-01';
    this.selectedTickers = status ? Object.keys(TICKER_UNIVERSE).filter(t => !this.isStaticallyUnavailable(t, start)) : [];
    this.updateActiveChips();
    this.renderModalCheckboxes();
  }

  static resetDefaults() {
    const start = document.getElementById('startMonth')?.value || '2000-01';
    this.selectedTickers = ['SPMO', 'QQQM', 'SPY', 'VOO'].filter(t => !this.isStaticallyUnavailable(t, start));
    this.updateActiveChips();
    this.renderModalCheckboxes();
  }

  static updateActiveChips() {
    const c = document.getElementById('activeChips');
    const cnt = document.getElementById('selectedCount');
    const total = document.getElementById('universeCount');
    if (cnt) cnt.textContent = this.selectedTickers.length;
    if (total) total.textContent = Object.keys(TICKER_UNIVERSE).length;
    this.updateStaleHint();
    if (!c) return;
    if (this.selectedTickers.length === 0) {
      c.innerHTML = '<span class="text-xs text-slate-500">선택된 개별 자산이 없습니다. (믹스 전략만으로 실행할 수 있습니다.)</span>';
      return;
    }
    c.innerHTML = this.selectedTickers.map(t => `
      <div class="inline-flex items-center gap-1 bg-emerald-950/80 border border-emerald-600/50 text-emerald-300 text-xs px-2 py-0.5 rounded whitespace-nowrap">
        <span class="font-bold">${QuantUtils.escapeHTML(t)}</span>
        <button data-remove-ticker="${QuantUtils.escapeHTML(t)}" aria-label="${QuantUtils.escapeHTML(t)} 제거" class="hover:text-rose-400 ml-1">×</button>
      </div>`).join('');
  }

  /* ------------------------------------------------------------ 커스텀 믹스 */
  static scheduleAutoRun() {
    clearTimeout(this.autoRunTimer);
    this.autoRunTimer = setTimeout(() => this.runBacktest(), 600);
  }

  static bindMixEvents() {
    const box = document.getElementById('customMixList');
    if (!box) return;
    box.addEventListener('change', (ev) => {
      const el = ev.target;
      const card = el.closest('[data-mix-id]');
      if (!card) return;
      const id = card.dataset.mixId;
      const act = el.dataset.act;
      if (act === 'name') {
        const nm = el.value.trim().slice(0, 60) || '이름 없는 전략';
        MixStore.mutate(() => { const m = MixStore.find(id); if (m) m.name = nm; }, { rerender: false });
        el.value = nm;
      }
      else if (act === 'enabled') { MixStore.mutate(() => { const m = MixStore.find(id); if (m) m.enabled = el.checked; }); this.scheduleAutoRun(); }
      else if (act === 'freq') { MixStore.mutate(() => { const m = MixStore.find(id); if (m && MixStore.FREQS.includes(el.value)) m.rebalanceFreq = el.value; }); this.scheduleAutoRun(); }
      else if (act === 'weight') {
        const t = el.dataset.ticker;
        const v = Math.max(0, Math.min(100, Number(el.value) || 0));
        MixStore.mutate(() => { const m = MixStore.find(id); if (m && t in m.allocations) m.allocations[t] = Math.round(v * 10) / 10; }, { rerender: false });
        el.value = MixStore.find(id)?.allocations[t] ?? 0;
        this.updateMixSumLabel(card, MixStore.find(id));
        this.scheduleAutoRun();
      }
    });
    box.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-act]');
      if (!b) return;
      const card = b.closest('[data-mix-id]');
      if (!card) return;
      const id = card.dataset.mixId;
      const act = b.dataset.act;
      if (act === 'delete') this.deleteMix(id);
      else if (act === 'normalize') this.autoNormalizeMixWeights(id);
      else if (act === 'remove-asset') { const t = b.dataset.ticker; MixStore.mutate(() => { const m = MixStore.find(id); if (m) delete m.allocations[t]; }); this.scheduleAutoRun(); }
      else if (act === 'add-asset') {
        const sel = card.querySelector('select[data-act="add-select"]');
        const t = sel?.value;
        if (!t || !TICKER_UNIVERSE[t]) return;
        MixStore.mutate(() => { const m = MixStore.find(id); if (m && !(t in m.allocations)) m.allocations[t] = 0; });
      }
    });
  }

  /** 믹스 삭제 — 실수로 지워도 알림의 '되돌리기'로 같은 자리에 복구 */
  static deleteMix(id) {
    const i = MixStore.list.findIndex(m => m.id === id);
    if (i < 0) return;
    const removed = MixStore.list[i];
    MixStore.mutate(list => { list.splice(i, 1); });
    this.scheduleAutoRun();
    ToastNotifier.show(`[${removed.name}] 믹스를 삭제했습니다.`, 'info', true, {
      label: '되돌리기',
      onClick: () => {
        if (MixStore.find(removed.id)) return;
        if (MixStore.list.length >= MixStore.MAX) { ToastNotifier.show(`믹스가 이미 ${MixStore.MAX}개라 되돌릴 수 없습니다.`, 'warning'); return; }
        MixStore.mutate(list => { list.splice(Math.min(i, list.length), 0, removed); });
        this.scheduleAutoRun();
      }
    });
  }

  static renderCustomMixes() {
    const box = document.getElementById('customMixList');
    if (!box) return;
    if (MixStore.list.length === 0) {
      box.innerHTML = '<div class="text-xs text-slate-500">커스텀 믹스가 없습니다. 새 전략을 추가하거나 저장해 둔 파일을 불러오세요. (개별 자산만으로도 실행할 수 있습니다.)</div>';
      return;
    }
    const start = document.getElementById('startMonth')?.value || '2000-01';
    const esc = QuantUtils.escapeHTML;
    box.innerHTML = MixStore.list.map(mix => {
      let total = 0;
      Object.values(mix.allocations).forEach(w => { total += Number(w) || 0; });
      const okSum = Math.abs(total - 100) < 0.05;
      const rows = Object.entries(mix.allocations).map(([t, w]) => {
        const bad = this.isStaticallyUnavailable(t, start);
        return `
        <div class="flex items-center gap-2 bg-slate-900 px-2.5 py-1.5 rounded border ${bad ? 'border-rose-800' : 'border-slate-800'} text-xs">
          <span class="font-bold ${bad ? 'text-rose-400' : 'text-slate-200'} w-24 truncate" title="${esc(TICKER_UNIVERSE[t]?.name || t)}">${esc(t)}</span>
          <input type="number" data-act="weight" data-ticker="${esc(t)}" value="${esc(w)}" min="0" max="100" step="5" aria-label="${esc(t)} 비중" class="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-center text-amber-300 font-bold">
          <span class="text-slate-400">%</span>
          <button data-act="remove-asset" data-ticker="${esc(t)}" class="text-rose-400 hover:text-rose-300 font-bold ml-auto px-1" title="종목 삭제" aria-label="${esc(t)} 삭제">×</button>
        </div>`;
      }).join('');
      const addOpts = Object.keys(TICKER_UNIVERSE).filter(t => !(t in mix.allocations))
        .map(t => `<option value="${esc(t)}">${esc(t)} (${esc(TICKER_UNIVERSE[t].name)})</option>`).join('');
      const freqOpts = MixStore.FREQS.map(f => `<option value="${f}" ${mix.rebalanceFreq === f ? 'selected' : ''}>${esc(MixStore.FREQ_LABEL[f])}</option>`).join('');
      return `
      <div data-mix-id="${esc(mix.id)}" class="bg-slate-950 p-3.5 rounded-lg border border-slate-800 space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap pb-1 border-b border-slate-800/60">
          <div class="flex items-center gap-2 flex-wrap">
            <input type="checkbox" data-act="enabled" ${mix.enabled ? 'checked' : ''} aria-label="전략 활성화" class="accent-amber-500 w-4 h-4 cursor-pointer">
            <input type="text" data-act="name" value="${esc(mix.name)}" maxlength="60" aria-label="전략 이름" class="bg-transparent font-bold text-xs text-amber-400 border-b border-dashed border-slate-700 focus:border-amber-400 focus:outline-none px-1 py-0.5 w-48 sm:w-60">
            <label class="text-[11px] text-slate-400 flex items-center gap-1">리밸런싱
              <select data-act="freq" class="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-cyan-300 font-bold">${freqOpts}</select>
            </label>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <span data-role="sum" class="text-xs font-bold ${okSum ? 'text-emerald-400' : 'text-rose-400'}">비중 합: ${Math.round(total * 10) / 10}%${okSum ? '' : ' (실행 시 비율대로 환산)'}</span>
            <button data-act="normalize" class="bg-amber-950/80 hover:bg-amber-900 text-amber-300 border border-amber-700/60 text-[11px] font-bold px-2 py-0.5 rounded transition whitespace-nowrap">⚡ 100% 맞춤</button>
            <button data-act="delete" class="text-slate-500 hover:text-rose-400 text-xs font-bold px-1.5 py-0.5">삭제</button>
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">${rows || '<span class="text-[11px] text-slate-500">종목을 추가하세요.</span>'}</div>
        <div class="flex items-center gap-2 pt-1 flex-wrap">
          <select data-act="add-select" aria-label="추가할 종목" ${addOpts ? '' : 'disabled'} class="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-slate-300 max-w-full disabled:opacity-50">${addOpts || '<option value="">추가 가능한 종목 없음</option>'}</select>
          <button data-act="add-asset" ${addOpts ? '' : 'disabled'} class="bg-slate-800 hover:bg-slate-700 text-xs text-amber-300 px-2.5 py-1 rounded border border-slate-700 font-bold">+ 종목 추가</button>
        </div>
      </div>`;
    }).join('');
  }

  static updateMixSumLabel(card, mix) {
    const el = card?.querySelector('[data-role="sum"]');
    if (!el || !mix) return;
    let total = 0;
    Object.values(mix.allocations).forEach(w => { total += Number(w) || 0; });
    const ok = Math.abs(total - 100) < 0.05;
    el.className = `text-xs font-bold ${ok ? 'text-emerald-400' : 'text-rose-400'}`;
    el.textContent = `비중 합: ${Math.round(total * 10) / 10}%${ok ? '' : ' (실행 시 비율대로 환산)'}`;
  }

  static addNewMixStrategy() {
    if (MixStore.list.length >= MixStore.MAX) { ToastNotifier.show(`커스텀 믹스는 최대 ${MixStore.MAX}개까지 추가할 수 있습니다.`, 'warning'); return; }
    MixStore.mutate(list => list.push(MixStore.sanitize({ name: `새 커스텀 전략 ${list.length + 1}`, allocations: { SPY: 50, QQQM: 50 }, rebalanceFreq: 'yearly' }, new Set(list.map(m => m.id)))));
    this.scheduleAutoRun();
  }

  static autoNormalizeMixWeights(id) {
    const mix = MixStore.find(id);
    if (!mix) return;
    const ts = Object.keys(mix.allocations);
    let total = 0;
    ts.forEach(t => { total += Number(mix.allocations[t]) || 0; });
    if (total <= 0) { ToastNotifier.show('비중 합계가 0%입니다. 먼저 1개 이상 종목의 비중을 입력하세요.', 'warning'); return; }
    // 0.1%p 단위 최대 잔여(largest remainder) 배분: 양(+)의 비중 자산끼리만 반올림 잔차를 나누고, 0% 자산은 그대로 둔다
    // (마지막 자산에 100 − 합계를 몰아주면 0% 자산이 음수·양수 비중을 떠안는 문제가 있었다)
    MixStore.mutate(() => {
      const units = MixStore.normalizeUnits(mix.allocations, 1000);
      ts.forEach(t => { mix.allocations[t] = (units[t] || 0) / 10; });
    });
    ToastNotifier.show(`⚡ [${mix.name}] 비중 합계를 100%로 맞췄습니다.`, 'success');
    this.scheduleAutoRun();
  }

  static exportStrategies() {
    const blob = new Blob([JSON.stringify(MixStore.list, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `custom_mix_strategies_${Date.now()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ToastNotifier.show('전략 설정 파일을 저장했습니다.', 'success');
  }

  static importStrategies(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 512 * 1024) { ToastNotifier.show('파일이 너무 큽니다 (최대 512KB).', 'error'); return; }
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (!Array.isArray(data)) throw new Error('배열 형식이 아님');
        const used = new Set();
        const valid = data.map(src => ({ src, m: MixStore.sanitize(src, used) })).filter(x => x.m && Object.keys(x.m.allocations).length > 0);
        if (valid.length === 0) throw new Error('유효한 전략 없음');
        const kept = valid.slice(0, MixStore.MAX);
        const clean = kept.map(x => x.m);
        const before = MixStore.list.slice();
        MixStore.mutate(list => { list.splice(0, list.length, ...clean); });
        const notes = [];
        if (data.length > valid.length) notes.push(`유효하지 않거나 알 수 없는 종목만 있는 ${data.length - valid.length}개 제외`);
        if (valid.length > kept.length) notes.push(`최대 ${MixStore.MAX}개까지라 뒤쪽 ${valid.length - kept.length}개 제외`);
        const lost = new Set();
        kept.forEach(({ src, m }) => Object.keys(src.allocations || {}).forEach(t => { if (!Object.prototype.hasOwnProperty.call(m.allocations, t)) lost.add(t.slice(0, 20)); }));
        if (lost.size) notes.push(`목록에 없거나 비중이 잘못된 종목 ${lost.size}개를 빼고 불러옴: ${Array.from(lost).slice(0, 5).join(', ')}${lost.size > 5 ? ' 등' : ''} — 비중 합을 확인하세요`);
        ToastNotifier.show(`전략 ${clean.length}개를 불러와 기존 믹스 ${before.length}개와 바꿨습니다.${notes.length ? '\n' + notes.map(x => `• ${x}`).join('\n') : ''}`, notes.length ? 'warning' : 'success', true, {
          label: '되돌리기',
          onClick: () => { MixStore.mutate(list => { list.splice(0, list.length, ...before); }); this.runBacktest(); }
        });
        this.runBacktest();
      } catch (err) {
        ToastNotifier.show(`전략 파일 형식이 올바르지 않습니다: ${err.message}`, 'error');
      }
    };
    reader.onerror = () => ToastNotifier.show('전략 파일을 읽는 중 오류가 발생했습니다.', 'error');
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------ AI 최적화 */
  static async openAIOptimizerModal() {
    try { this.validateDateRange(); this.readConfig(); } catch (err) { ToastNotifier.show(err.message, 'error'); return; }
    document.getElementById('aiOptimizerModal')?.classList.remove('hidden');
    await this.runAIOptimizer();
  }

  static closeAIOptimizerModal() {
    this.optToken++;
    if (typeof PortfolioOptimizerEngine !== 'undefined' && PortfolioOptimizerEngine.cancelScreen) {
      PortfolioOptimizerEngine.cancelScreen();
    }
    const optBtn = document.getElementById('aiOptRunBtn');
    if (optBtn) optBtn.disabled = false;
    document.getElementById('aiOptimizerModal')?.classList.add('hidden');
  }

  static async runAIOptimizer() {
    const token = ++this.optToken;
    const optBtn = document.getElementById('aiOptRunBtn');
    const loading = document.getElementById('aiOptLoading');
    const box = document.getElementById('aiOptResults');
    const sub = document.getElementById('aiOptimizerSubtitle');
    const loadMsg = document.getElementById('aiOptLoadingMsg');
    let startMonth, endMonth, config;
    try { ({ startMonth, endMonth } = this.validateDateRange()); config = this.readConfig(); } catch (err) {
      loading?.classList.add('hidden');
      if (box) { box.classList.remove('hidden'); box.innerHTML = `<div class="p-6 text-center text-rose-400">${QuantUtils.escapeHTML(err.message || String(err))}</div>`; }
      ToastNotifier.show(err.message, 'error');
      return;
    }
    const universeType = document.getElementById('aiOptUniverseSelect')?.value || 'all';
    const rebalanceFreq = document.getElementById('aiOptRebalanceSelect')?.value || 'yearly';
    const excludeSynthetic = !!document.getElementById('aiOptExcludeSynth')?.checked;
    if (optBtn) optBtn.disabled = true;
    loading?.classList.remove('hidden');
    if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
    if (sub) sub.textContent = `검증 구간: ${startMonth} ~ ${endMonth} — 전수 조사 중...`;
    let res;
    try {
      res = await PortfolioOptimizerEngine.optimize({
        startMonth, endMonth, universeType, selectedTickers: this.selectedTickers, rebalanceFreq, excludeSynthetic, config,
        isCancelled: () => token !== this.optToken,
        onProgress: (v, msg) => { if (token === this.optToken && loadMsg) loadMsg.textContent = `${msg} (${Math.round(v * 100)}%)`; }
      });
    } catch (err) {
      if ((err && err.message === 'cancelled') || token !== this.optToken) return;
      console.error(err);
      res = { error: err.message || String(err) };
    } finally {
      if (optBtn && token === this.optToken) optBtn.disabled = false;
    }
    if (token !== this.optToken || res?.cancelled) return;
    loading?.classList.add('hidden');
    if (!box) return;
    box.classList.remove('hidden');
    if (res.error) {
      box.innerHTML = `<div class="p-6 text-center text-slate-400">${QuantUtils.escapeHTML(res.error)}</div>`;
      return;
    }
    const esc = QuantUtils.escapeHTML;
    if (sub) {
      sub.innerHTML = `학습 구간 <span class="text-emerald-400 font-bold">${esc(res.trainRange[0])} ~ ${esc(res.trainRange[1])}</span>`
        + (res.testRange ? ` · 검증(표본 외) <span class="text-cyan-400 font-bold">${esc(res.testRange[0])} ~ ${esc(res.testRange[1])}</span>` : ' · (4년 미만: 검증 구간 없음)')
        + ` · 스크리닝 <span class="text-amber-400 font-bold">${res.totalEvaluated.toLocaleString()}</span>개 → 실제 엔진 재채점 ${res.realEvaluated}개 · 대상 ${res.validCount}종목`;
    }
    const fmtPct = (v, d = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`;
    const card = (title, icon, badge, d, best = false) => {
      if (!d) return '';
      const alloc = Object.entries(d.allocations).sort((a, b) => b[1] - a[1]);
      const payload = encodeURIComponent(JSON.stringify({ a: d.allocations, n: title, f: rebalanceFreq }));
      const oosRet = d.test ? (res.isDCA ? d.test.xirr : d.test.cagr) : 0;
      const testHtml = d.test ? `
        <div class="grid grid-cols-3 gap-2 text-[11px] bg-cyan-950/30 border border-cyan-900/60 rounded p-2">
          <div><span class="text-slate-500 block text-[10px]">${res.isDCA ? '표본 외 XIRR' : '표본 외 CAGR'}</span><span class="font-bold font-num ${oosRet >= 0 ? 'text-cyan-300' : 'text-rose-300'}">${fmtPct(oosRet)}</span></div>
          <div><span class="text-slate-500 block text-[10px]">표본 외 MDD</span><span class="font-bold font-num text-rose-300">-${d.test.mdd.toFixed(1)}%</span></div>
          <div><span class="text-slate-500 block text-[10px]">표본 외 샤프</span><span class="font-bold font-num text-amber-300">${d.test.sharpe.toFixed(2)}</span></div>
        </div>` : '';
      return `
      <div class="bg-slate-950/80 border ${best ? 'border-amber-500/80' : 'border-slate-800'} rounded-xl p-3.5 space-y-3">
        <div class="flex items-center justify-between flex-wrap gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span>${icon}</span>
            <h4 class="font-bold text-xs ${best ? 'text-amber-400' : 'text-slate-200'}">${esc(title)}</h4>
            <span class="text-[10px] ${badge} px-2 py-0.5 rounded font-bold whitespace-nowrap">학습구간 점수 ${d.score}점</span>
            ${d.synthShare > 0.001 ? `<span class="text-[10px] bg-cyan-950 text-cyan-300 border border-cyan-800 px-1.5 py-0.5 rounded">합성데이터 비중 ${(d.synthShare * 100).toFixed(0)}%</span>` : ''}
            ${d.rankEligible === false ? `<span class="text-[10px] bg-rose-950 text-rose-300 border border-rose-700 px-1.5 py-0.5 rounded font-bold">⚠️ 모델 추정 ${(d.modelShare * 100).toFixed(0)}% 포함 (실데이터 조합 없음)</span>` : ''}
            ${isFinite(d.dsrProb) ? `<span class="text-[10px] ${d.dsrProb >= 80 ? 'bg-emerald-950 text-emerald-300 border-emerald-800' : (d.dsrProb >= 50 ? 'bg-slate-900 text-slate-300 border-slate-700' : 'bg-rose-950 text-rose-300 border-rose-800')} border px-1.5 py-0.5 rounded" title="${d.dsrBasis === 'reference' ? 'Deflated Sharpe Ratio는 샤프 최대 조합을 고를 때의 다중검정 보정입니다. 이 조합은 다른 기준(점수·MDD·수익)으로 골랐으므로 샤프 유의성 참고값입니다.' : 'Deflated Sharpe Ratio — 스크리닝 시행들의 실제 샤프 분산으로 기대 최대 샤프를 보정한 신뢰도'}${d.dsrTrialSd !== null && d.dsrTrialSd !== undefined ? ` (시행 간 샤프 표준편차 ${d.dsrTrialSd.toFixed(2)})` : ''}">${d.dsrBasis === 'reference' ? 'DSR 참고' : '다중검정 신뢰도(DSR)'} ${d.dsrProb.toFixed(0)}% (유효시행 ${d.nEff}회)</span>` : ''}
            ${d.oosDegraded ? `<span class="text-[10px] bg-rose-950 text-rose-300 border border-rose-700 px-1.5 py-0.5 rounded font-bold">⚠️ 과최적화 의심 (표본 외 급락)</span>` : ''}
          </div>
          <button data-apply="${payload}" class="bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-bold text-xs px-3.5 py-1.5 rounded-lg transition whitespace-nowrap">✨ 새 믹스로 추가</button>
        </div>
        <div class="flex items-center gap-1.5 flex-wrap">${alloc.map(([t, w]) => `<span class="inline-flex items-center gap-1 bg-slate-900 border border-slate-700 px-2 py-0.5 rounded text-xs"><strong class="text-slate-100">${esc(t)}</strong><span class="text-amber-400 font-bold font-num">${w}%</span></span>`).join('')}</div>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div class="bg-slate-900/60 p-2 rounded border border-slate-800/80"><span class="text-slate-500 block text-[10px]">${res.isDCA ? '학습 XIRR (적립식)' : '학습 CAGR'}</span><span class="font-bold text-cyan-400 font-num">${fmtPct(res.isDCA ? d.xirr : d.cagr)}</span></div>
          <div class="bg-slate-900/60 p-2 rounded border border-slate-800/80"><span class="text-slate-500 block text-[10px]">학습 MDD</span><span class="font-bold text-rose-400 font-num">-${d.mdd.toFixed(1)}%</span></div>
          <div class="bg-slate-900/60 p-2 rounded border border-slate-800/80"><span class="text-slate-500 block text-[10px]">샤프</span><span class="font-bold text-amber-300 font-num">${d.sharpe.toFixed(2)}</span></div>
          <div class="bg-slate-900/60 p-2 rounded border border-slate-800/80"><span class="text-slate-500 block text-[10px]">소티노</span><span class="font-bold text-emerald-400 font-num">${d.sortino.toFixed(2)}</span></div>
        </div>
        ${testHtml}
      </div>`;
    };
    const ch = res.champions;
    box.innerHTML = `
      <div class="bg-amber-950/40 border border-amber-800/60 rounded-lg p-2.5 text-[11px] text-amber-200 leading-relaxed">
        ⚠️ 과거 데이터에서 가장 좋았던 조합을 고르는 방식이라 <b>과최적화(데이터 스누핑)</b> 위험이 큽니다. 학습 구간 성과보다 <b>표본 외(검증) 성과</b>를 중시하고, 종목 목록 자체의 생존 편향(현재 살아남은 대형주)도 감안하세요.
      </div>
      ${QuantUtils.daysBetween(res.trainRange[0], res.trainRange[1]) < 365 * 3 - 5 ? `<div class="bg-rose-950/40 border border-rose-800/60 rounded-lg p-2.5 text-[11px] text-rose-200 leading-relaxed">⏳ 학습 구간이 약 ${Math.max(1, Math.round(QuantUtils.daysBetween(res.trainRange[0], res.trainRange[1]) / 30.44))}개월뿐입니다. 3년이 안 되는 기간에서 고른 최고 조합은 <b>우연히 그 기간에 오른 종목</b>일 가능성이 커서 비중을 정하는 근거로 쓰기 어렵습니다. 시작 월을 앞당겨 다시 확인하세요.</div>` : ''}
      ${res.staticExcluded?.length ? `<div class="bg-slate-950/80 border border-slate-700 rounded-lg p-2.5 text-[11px] text-slate-300 leading-relaxed">📅 ${esc(startMonth)} 시점에 상장 전이거나 백필 하한 이전인 <b>${res.staticExcluded.length}종목</b>은 탐색에서 제외했습니다: ${esc(res.staticExcluded.slice(0, 12).join(', '))}${res.staticExcluded.length > 12 ? ` 외 ${res.staticExcluded.length - 12}종목` : ''}</div>` : ''}
      ${res.modelExcluded > 0 ? `<div class="bg-slate-950/80 border border-slate-700 rounded-lg p-2.5 text-[11px] text-slate-300 leading-relaxed">🧪 학습 구간에서 상장 이전 모델 추정(팩터 회귀·레버리지 수식·듀레이션·유사 지수 대체) 비중이 ${Math.round(GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX * 100)}% 이상인 후보 <b>${res.modelExcluded}개</b>는 챔피언 선발에서 제외했습니다 (실데이터·지수 추종 백필 조합끼리만 순위 비교).</div>` : ''}
      ${res.modelFallback ? `<div class="bg-rose-950/40 border border-rose-800/60 rounded-lg p-2.5 text-[11px] text-rose-200 leading-relaxed">🧪 모든 후보가 상장 이전 모델 추정 구간을 ${Math.round(GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX * 100)}% 이상 포함해 <b>추정치 기준으로 선발</b>했습니다. 시작 월을 늦추거나 '합성(백필) 구간 있는 자산 제외'를 켜면 실데이터로 비교할 수 있습니다.</div>` : ''}
      ${card('최고 종합점수 전략', '👑', 'bg-amber-950 text-amber-300 border border-amber-700', ch.bestScore, true)}
      ${card('최대 샤프 지수 전략', '📈', 'bg-emerald-950 text-emerald-300 border border-emerald-700', ch.maxSharpe)}
      ${card('최저 낙폭(MDD) 전략', '🛡️', 'bg-purple-950 text-purple-300 border border-purple-700', ch.minMDD)}
      ${card('최고 수익률 전략', '🔥', 'bg-cyan-950 text-cyan-300 border border-cyan-700', ch.maxReturn)}`;
    box.querySelectorAll('button[data-apply]').forEach(b => b.addEventListener('click', () => {
      try {
        const p = JSON.parse(decodeURIComponent(b.dataset.apply));
        this.applyOptimalMix(p.a, `[탐색] ${p.n} (${startMonth}~${endMonth})`, p.f);
      } catch { ToastNotifier.show('적용 중 오류가 발생했습니다.', 'error'); }
    }));
  }

  static applyOptimalMix(allocMap, name, freq) {
    if (MixStore.list.length >= MixStore.MAX) { ToastNotifier.show(`믹스가 이미 ${MixStore.MAX}개입니다. 하나를 삭제한 뒤 다시 시도하세요.`, 'warning'); return; }
    const m = MixStore.sanitize({ name, allocations: allocMap, rebalanceFreq: freq }, new Set(MixStore.list.map(x => x.id)));
    MixStore.mutate(list => list.push(m));
    this.closeAIOptimizerModal();
    ToastNotifier.show(`'${m.name}'을(를) 새 믹스로 추가했습니다.`, 'success');
    this.runBacktest();
  }

  /** 결과에 영향을 주는 현재 설정값 (믹스 변경은 자동으로 다시 실행되므로 제외) */
  static settingsSignature() {
    const v = (id) => String(document.getElementById(id)?.value ?? '');
    const mode = v('investMode'), tax = v('taxMode');
    const money = { dca: ['monthlyKrw'], lumpSum: ['lumpSumKrw'], dynamicDCA: ['smartMonthlyKrw', 'smartDrop1', 'smartMult1', 'smartDrop2', 'smartMult2'] }[mode] || [];
    return JSON.stringify([v('startMonth'), v('endMonth'), mode, money.map(v), v('fxSpread'), v('brokerFee'), tax, tax === 'fifo' && document.getElementById('taxHarvestToggle')?.checked !== false, this.selectedTickers.slice().sort()]);
  }

  /** 설정을 바꾸고 아직 실행하지 않았으면, 아래 결과가 이전 설정 기준임을 결과 바로 위에 알린다 */
  static updateStaleHint() {
    const running = !!document.getElementById('runBtn')?.disabled;
    const stale = !!(!running && this.currentResults && this.ranSignature && this.ranSignature !== this.settingsSignature());
    document.getElementById('staleHint')?.classList.toggle('hidden', !stale);
    return stale;
  }

  /* ------------------------------------------------------------ 진행 상태 */
  static setProgress(pct, label) {
    clearTimeout(this._progressTimer);
    const c = document.getElementById('progressContainer');
    const bar = document.getElementById('progressBar');
    const pp = document.getElementById('progressPercent');
    const pl = document.getElementById('progressLabel');
    if (!c) return;
    c.classList.remove('hidden');
    bar.style.width = `${Math.min(100, pct)}%`;
    pp.textContent = `${Math.round(Math.min(100, pct))}%`;
    if (label) pl.textContent = label;
    if (pct >= 100) this._progressTimer = setTimeout(() => c.classList.add('hidden'), 500);
  }

  static setEngineStatus(state, text) {
    const dot = document.getElementById('statusDot');
    document.getElementById('statusText').textContent = text;
    dot.className = state === 'loading' ? 'w-2 h-2 rounded-full bg-amber-400 animate-ping'
      : state === 'success' ? 'w-2 h-2 rounded-full bg-emerald-400' : 'w-2 h-2 rounded-full bg-rose-500';
  }

  static hideProgress() {
    clearTimeout(this._progressTimer);
    document.getElementById('progressContainer')?.classList.add('hidden');
  }

  static clearResultsUI(emptyMsg) {
    this.hideProgress();
    this.currentResults = null;
    this.baseline = null;
    this.runInputs = null;
    this.currentDates = [];
    this.ranSignature = null;
    this.updateStaleHint();
    this.hideChartNote();
    if (this.chartInstance) { this.chartInstance.destroy(); this.chartInstance = null; }
    const setHtml = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
    setHtml('summaryCards', '');
    setHtml('summaryTableBody', `<tr><td colspan="17" class="px-4 py-6 text-rose-400"><div class="table-note">${QuantUtils.escapeHTML(emptyMsg)}</div></td></tr>`);
    setHtml('ffTableBody', '<tr><td colspan="10" class="px-4 py-4 text-slate-500"><div class="table-note">백테스트 실행 후 표시됩니다.</div></td></tr>');
    setHtml('heatmapTableBody', '');
    setHtml('scoreCardsGrid', '');
    setHtml('scoreExplanationBox', '');
    setHtml('scoreStabilityBox', '');
    setHtml('scoreErrorBox', '');
    setHtml('heatmapTickerSelect', '');
    setHtml('scoreTickerSelect', '');
    this.selectedMcTicker = null;
    if (this.activeTab === 'montecarlo') this.updateMcDescription();
  }

  /* ------------------------------------------------------------ 백테스트 실행 */
  static async runBacktest() {
    clearTimeout(this.autoRunTimer);
    this.autoRunTimer = null;
    const token = ++this.runToken;
    const btn = document.getElementById('runBtn');
    try {
      this.setupDateLimits();
      const { startMonth, endMonth } = this.validateDateRange();
      const config = this.readConfig();
      const signature = this.settingsSignature();
      if (btn) btn.disabled = true;
      this.updateStaleHint();

      const notices = [];
      const selected = this.selectedTickers.slice();
      const invalidSel = selected.filter(t => this.isStaticallyUnavailable(t, startMonth));
      if (invalidSel.length) {
        this.clearResultsUI('선택 기간에 데이터가 없는 종목이 있어 실행하지 않았습니다. 종목을 빼거나 시작 월을 조정하세요.');
        this.setEngineStatus('error', '실행 중단');
        this.renderNotices([]);
        ToastNotifier.show(`🚫 선택 기간 시작(${startMonth}) 이전 데이터가 없는 종목이 있습니다:\n${invalidSel.map(t => `• ${t} (${TICKER_UNIVERSE[t].allowBackfill ? TICKER_UNIVERSE[t].backfillMinDate : TICKER_UNIVERSE[t].inceptDate}~)`).join('\n')}`, 'error');
        return;
      }
      const enabled = MixStore.list.filter(m => m.enabled && Object.values(m.allocations).some(w => w > 0));
      const mixes = [];
      enabled.forEach(m => {
        const bad = Object.keys(m.allocations).filter(t => m.allocations[t] > 0 && this.isStaticallyUnavailable(t, startMonth));
        if (bad.length) notices.push({ type: 'warning', text: `믹스 [${m.name}] 제외: ${bad.join(', ')} 종목이 ${startMonth} 시점에 데이터가 없습니다.` });
        else mixes.push(m);
      });
      if (selected.length === 0 && mixes.length === 0) {
        this.clearResultsUI('분석할 개별 자산이나 활성화된 믹스 전략을 선택하세요.');
        this.setEngineStatus('error', '선택 필요');
        this.renderNotices(notices);
        return;
      }

      const strategyAssets = Array.from(new Set([...selected, ...mixes.flatMap(m => Object.keys(m.allocations).filter(t => m.allocations[t] > 0))]));
      const fm = FactorData.meta();
      const ffEnd = fm ? ([fm.ffLast, fm.momLast].filter(Boolean).sort()[0] || '') : '';
      const needProxy = !ffEnd || (ffEnd < `${endMonth}-31` && QuantUtils.daysBetween(`${startMonth}-01`, ffEnd) < 160);
      const required = strategyAssets.concat(['SPY'], needProxy ? ['IWM', 'SCHD'] : []);
      const startYear = parseInt(startMonth.substring(0, 4), 10);
      const curYear = MarketDataFetcher.maxAvailableYear();
      const needTail = MarketDataFetcher.needsRecentTail(strategyAssets, endMonth);

      this.setEngineStatus('loading', '시세 수신 중...');
      this.setProgress(5, '시세 수신 중...');
      const loaded = await DataPipeline.load(required, startYear, curYear, { offlineOnly: !needTail, onProgress: v => this.setProgress(5 + v * 40, '시세 수신 중...') });
      if (token !== this.runToken) return;
      if (needTail && typeof MarketTimingEngine !== 'undefined') {
        const prevAsOf = this.timingData?.asOf || '';
        const gTail = MarketDataFetcher._tail.get('^GSPC')?.asOf || '';
        const nTail = MarketDataFetcher._tail.get('^NDX')?.asOf || '';
        if (gTail && nTail && gTail > prevAsOf && nTail > prevAsOf) this.refreshMarketTiming(false);
      }

      const { dates, calendar } = CalendarBuilder.build(loaded.raw, strategyAssets.filter(k => loaded.raw[k]), `${startMonth}-01`);
      const e = QuantUtils.lastIndexLE(dates, `${endMonth}-31`);
      if (dates.length === 0 || e < 20) throw new Error('지정한 기간에 시세 데이터가 부족합니다 (최소 약 1개월 이상).');
      this.setProgress(50, '백필 합성 중...');
      const processed = MultiFactorSynthesisEngine.process(loaded.raw, dates);
      const s = 0;

      // 런타임 가용성 검사 (실제 로딩된 데이터 기준)
      const selMissing = DataAvailability.check(selected, processed, dates, s);
      if (selMissing.length) {
        this.clearResultsUI('선택 기간에 데이터가 없는 종목이 있어 실행하지 않았습니다. 종목을 빼거나 시작 월을 조정하세요.');
        this.setEngineStatus('error', '실행 중단');
        this.renderNotices(notices);
        ToastNotifier.show(`🚫 다음 종목은 ${dates[s]} 시점에 데이터가 없어 실행할 수 없습니다:\n${selMissing.map(m => `• ${m.ticker}: ${m.reason}`).join('\n')}`, 'error');
        return;
      }
      const okMixes = mixes.filter(m => {
        const miss = DataAvailability.check(Object.keys(m.allocations).filter(t => m.allocations[t] > 0), processed, dates, s);
        if (miss.length) notices.push({ type: 'warning', text: `믹스 [${m.name}] 제외: ${miss.map(x => `${x.ticker}(${x.reason})`).join(', ')}` });
        return miss.length === 0;
      });
      if (selected.length === 0 && okMixes.length === 0) {
        this.clearResultsUI('실행 가능한 개별 자산이나 믹스 전략이 없습니다. 안내를 확인하세요.');
        this.renderNotices(notices);
        this.setEngineStatus('error', '실행 중단');
        return;
      }

      const ctx = BacktestRunner.buildContext(dates, processed, loaded.fx, s, e);
      // 최신 시세를 받지 못해 자료가 종료 월보다 먼저 끝나면, 자료가 없는 달은 표본 기간으로 세지 않는다
      const lastMonth = dates[e].slice(0, 7);
      const periodMonths = QuantScoreEngine.calculatePeriodMonths(startMonth, lastMonth < endMonth ? lastMonth : endMonth);
      const specs = selected.map(t => ({ key: t, name: TICKER_UNIVERSE[t]?.name || t, allocations: { [t]: 100 }, rebalanceFreq: 'none', isMix: false }));
      const usedKeys = new Set(specs.map(sp => sp.key));
      okMixes.forEach(m => {
        let key = `[MIX] ${m.name}`, n = 2;
        while (usedKeys.has(key)) key = `[MIX] ${m.name} #${n++}`;
        usedKeys.add(key);
        const alloc = {};
        Object.entries(m.allocations).forEach(([t, w]) => { if (w > 0) alloc[t] = w; });
        specs.push({ key, name: m.name, allocations: alloc, rebalanceFreq: m.rebalanceFreq, isMix: true });
      });

      this.setEngineStatus('loading', '시뮬레이션 중...');
      const results = await BacktestRunner.runAll(specs, ctx, config, periodMonths, v => this.setProgress(55 + v * 45, `시뮬레이션 (${Math.round(v * 100)}%)`));
      if (token !== this.runToken) return;
      const baseline = BacktestRunner.runBaseline(ctx, config, periodMonths, results);

      this.collectNotices(notices, { loaded, processed, ctx, strategyAssets, calendar, config, s, e, results });
      this.currentResults = results;
      this.baseline = baseline;
      this.runInputs = { specs, ctx, config, periodMonths };
      this.currentDates = dates.slice(s, e + 1);
      this.currentConfig = config;
      this.ranSignature = signature;
      this.renderNotices(notices);
      this.renderDashboard(results, config.taxEnabled);
      this.setProgress(100, '완료');
      this.setEngineStatus('success', `완료 · ${this.currentDates[0]} ~ ${this.currentDates[this.currentDates.length - 1]}`);
    } catch (err) {
      if (token !== this.runToken) return;
      console.error('Backtest failed:', err);
      this.setEngineStatus('error', this.currentResults ? '오류 · 아래는 이전 결과' : '오류');
      this.setProgress(100, '실패');
      ToastNotifier.show(`⚠️ ${err.message || err}`, 'error');
    } finally {
      if (btn && token === this.runToken) btn.disabled = false;
      if (token === this.runToken) this.updateStaleHint();
    }
  }

  static collectNotices(notices, { loaded, processed, ctx, strategyAssets, calendar, config, s, e, results = null }) {
    const relevant = new Set(DataPipeline.expandRequired(strategyAssets));
    const failed = loaded.failed.filter(k => relevant.has(k));
    if (failed.length) notices.push({ type: 'error', text: `시세 수신 실패: ${failed.join(', ')} — 해당 자산에 의존하는 합성 구간은 생성되지 않았습니다.` });
    strategyAssets.forEach(k => {
      const si = processed.synthInfo[k];
      if (!si || si.realIdx <= s) return;
      const to = ctx.dates[Math.min(e, si.realIdx)];
      let detail = si.label;
      if (si.betas) {
        if (si.calibrated) {
          const betaDesc = si.betas.map((b, idx) => `${si.factorNames?.[idx] || `F${idx + 1}`} ${b.toFixed(2)}`).join(', ');
          const alphaDesc = si.alphaMode === 'retained_neg'
            ? `음수 추적손실 연 ${(si.alphaAnnRetained * 100).toFixed(si.alphaAnnRetained > -0.0005 ? 2 : 1)}% 유지(보수적)`
            : `양수 알파 연 +${(si.alphaAnnExcluded * 100).toFixed(1)}% 제외(보수적)`;
          const extras = [];
          if (si.staleExcluded > 0) extras.push(`비유동성 정체구간 ${si.staleExcluded}일 제외`);
          if (si.residualBootstrap) extras.push(si.residualMode === 'monthly_disp_vol_scaled' ? '월별 평균0·스타일분산 변동성연동 잔차 재구성' : '월별 평균0·변동성연동 잔차 재구성');
          if (si.histDivScaled) extras.push('연도별 시장배당률 연동 분배');
          detail += ` · 회귀 R²=${si.r2.toFixed(2)}, 베타=[${betaDesc}], ${alphaDesc}${extras.length ? ', ' + extras.join(', ') : ''}`;
        } else {
          detail += ' · 겹치는 실제 데이터 부족 → 기본 베타 사용';
        }
      } else if (si.method === 'bond_duration') {
        detail += ` · 보정 R²=${(si.r2 || 0).toFixed(2)}`;
      }
      notices.push({ type: 'info', text: `[합성] ${k}: ${ctx.dates[s]} ~ ${to} 구간은 추정치 — ${detail}` });
    });
    if (results) {
      const unranked = Object.values(results).filter(r => r.rankEligible === false);
      if (unranked.length) {
        const starts = unranked.map(r => this.modelFreeStart(r)).filter(Boolean).sort();
        const sug = starts.length ? starts[starts.length - 1] : null;
        notices.push({
          type: 'warning',
          text: `[순위 분리] ${unranked.map(r => `${r.ticker}(모델 추정 ${Math.round((r.factorSynthRatio || 0) * 100)}%)`).join(', ')} — 상장 이전 구간을 팩터 회귀·레버리지 수식·듀레이션 모델·비슷한 다른 지수로 추정한 비중이 ${Math.round(GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX * 100)}% 이상이라, 실데이터 전략과 같은 줄에서 순위를 매기지 않고 '모델 추정 포함' 그룹으로 분리했습니다.${sug ? ` 모든 전략을 실데이터로 비교하려면 시작 월을 ${sug} 이후로 설정하세요.` : ''}`
        });
      }
    }
    // 실데이터 내 초기 저유동성(거래정체) 구간 투명 안내 (팩터 백필 대상 자산만 표시, 가격은 원데이터 유지)
    strategyAssets.forEach(k => {
      if (QuantUtils.isDomestic(k) || TICKER_UNIVERSE[k]?.proxyType !== 'factor') return;
      const P = processed.prices[k], D = processed.divs[k];
      const fr = processed.firstReal[k];
      if (!P || fr === undefined || fr < 0) return;
      const fromI = Math.max(s + 1, fr + 1);
      if (fromI > e) return;
      let zeroCnt = 0, firstZ = '', lastZ = '';
      for (let i = fromI; i <= e; i++) {
        if (P[i - 1] > 0 && Math.abs((P[i] + D[i]) / P[i - 1] - 1) < 1e-7) {
          zeroCnt++;
          if (!firstZ) firstZ = ctx.dates[i];
          lastZ = ctx.dates[i];
        }
      }
      if (zeroCnt >= 20) {
        const excl = processed.synthInfo[k]?.staleExcluded || 0;
        const suffix = excl > 0
          ? `실데이터는 원형 유지하되 팩터 백필 회귀 보정에서 ${excl}일 자동 제외했습니다.`
          : '실데이터 원형을 그대로 사용했습니다.';
        notices.push({ type: 'info', text: `[유동성] ${k}: 실데이터 구간 내 거래정체(0% 수익률) ${zeroCnt}일 포함(${firstZ} ~ ${lastZ}) — ${suffix}` });
      }
    });
    // 원본 시세에 배당 기록이 빠진 구간 안내 (SMH: 2011년 말 ETF 전환 전 HOLDRS 시절)
    strategyAssets.forEach(k => {
      const g = TICKER_UNIVERSE[k]?.divGap;
      if (!g || ctx.dates[e].slice(0, 7) < g[0] || ctx.dates[s].slice(0, 7) > g[1]) return;
      notices.push({ type: 'info', text: `[배당] ${k}: 원본 시세의 ${g[0]} ~ ${g[1]} 구간에는 배당 기록이 없어, 이 기간 수익률은 실제보다 조금 낮게 잡힙니다.` });
    });
    // 원본 배당 데이터 이상치 안내 (직전 종가 대비 단일 배당 10% 이상 — Yahoo 원자료 오류 가능, 계산은 원자료 그대로)
    const divOutliers = [];
    strategyAssets.forEach(k => {
      PriceSeriesNormalizer.suspiciousDividends(loaded.raw[k], ctx.dates[s], ctx.dates[e], 0.10, MarketDataFetcher.resolveSymbol(k))
        .forEach(x => divOutliers.push(`${k} ${x.date} 주당 ${x.amount.toLocaleString()}${QuantUtils.isDomestic(k) ? '원' : '달러'}(직전 종가 대비 ${x.yieldPct.toFixed(1)}%)`));
    });
    if (divOutliers.length) {
      notices.push({ type: 'warning', text: `[배당 데이터 확인 필요] ${divOutliers.slice(0, 6).join(', ')}${divOutliers.length > 6 ? ` 외 ${divOutliers.length - 6}건` : ''} — 단일 배당으로는 이례적으로 큽니다. 원본(Yahoo) 데이터 오류이거나 실제 특별배당·자본이득 분배금일 수 있으니 공식 자료로 확인하세요. 오류라면 배당 재투자 효과가 과대 계산됩니다.` });
    }
    // 인적분할 등 기업행위 보정 안내 (원본 시세의 분할 왜곡을 엔진이 소급 보정한 구간이 기간 안에 있을 때)
    strategyAssets.forEach(k => {
      const ca = PriceSeriesNormalizer.KNOWN_CORPORATE_ACTIONS[MarketDataFetcher.resolveSymbol(k)];
      (ca?.spinoffs || []).forEach(so => {
        if (so.relist <= ctx.dates[s] || so.relist > ctx.dates[e]) return;
        const R = PriceSeriesNormalizer.spinoffHolderReturn(so) * 100;
        notices.push({ type: 'info', text: `[기업행위 보정] ${k}: ${so.label} — 원본 시세는 분할 신설회사 주식 가치나 주식 수 변화를 제대로 반영하지 못해 재상장일에 가짜 급등락이 생깁니다. 신설회사 주식을 재상장일 종가에 팔아 재투자한 것으로 보고 분할 이전 시세를 소급 조정했습니다 (거래정지 직전 대비 재상장일 주주 수익 ${R >= 0 ? '+' : ''}${R.toFixed(1)}%).` });
      });
    });
    // 시세 기준일 / 최근 구간 보충 결과
    const dbLast = (typeof EMBEDDED_OFFLINE_MARKET_DB !== 'undefined' && EMBEDDED_OFFLINE_MARKET_DB.meta?.lastDate) || null;
    const series = strategyAssets.concat(['SPY']).map(k => loaded.raw[k]).filter(Boolean).concat(loaded.fx ? [loaded.fx] : []);
    const added = strategyAssets.filter(k => loaded.raw[k]?.tailAdded > 0);
    const tailFailed = strategyAssets.filter(k => loaded.raw[k]?.tailFailed);
    if (loaded.fx?.tailFailed) tailFailed.push('USD/KRW 환율');
    const asOfs = series.map(r => r.asOf).filter(Boolean).sort();
    const asOf = asOfs.length ? asOfs[0] : ctx.dates[e];
    if (tailFailed.length) notices.push({ type: 'warning', text: `최근 시세 보충 실패: ${tailFailed.join(', ')} — 오프라인 DB 기준일(${dbLast || asOf})까지만 반영했습니다. 잠시 후 다시 실행하거나 GitHub Actions 주간 갱신을 기다리세요.` });
    else if (added.length) notices.push({ type: 'info', text: `시세 기준일 ${asOf} — 오프라인 DB(${dbLast || '-'}) 이후 최근 거래일을 Yahoo에서 자동 보충했습니다.` });
    else notices.push({ type: 'info', text: `시세 기준일 ${asOf}${dbLast ? ` (오프라인 DB 생성 기준 ${dbLast})` : ''}` });
    const fm = FactorData.meta();
    const ffEnd = fm ? ([fm.ffLast, fm.momLast].filter(Boolean).sort()[0] || '') : '';
    if (ffEnd && ffEnd < ctx.dates[e]) notices.push({ type: 'info', text: `Fama-French 팩터는 원본 공개 주기상 ${ffEnd}까지만 있습니다 — 이후 구간은 요인 회귀에서 제외되고, 무위험금리는 마지막 값을 사용합니다.` });
    const fxAssets = strategyAssets.some(k => !QuantUtils.isDomestic(k));
    if (fxAssets && ctx.fxMissing) notices.push({ type: 'error', text: 'USD/KRW 환율 데이터를 불러오지 못해 근사 환율로 계산했습니다. 결과 신뢰도가 낮습니다.' });
    else if (fxAssets && ctx.fxApprox) notices.push({ type: 'warning', text: `fx_history_db.js 를 불러오지 못해, ${ctx.firstFxDate || '2003-12'} 이전 환율은 한국은행 월평균 기반 근사치(선형보간, ±3%)로 계산했습니다.` });
    else if (fxAssets && ctx.fxH10) notices.push({ type: 'info', text: `환율: ${FxHistory.lastDate().slice(0, 4)}년까지는 미국 연준(H.10) 일별 고시환율, 이후는 Yahoo 일별 환율을 사용했습니다.${ctx.dates[s] < FxHistory.FREE_FLOAT_FROM ? ` ${FxHistory.FREE_FLOAT_FROM} 이전은 원화 하루 변동폭이 제한된 시기라 환율 위험이 지금보다 작게 나타납니다.` : ''}` });
    strategyAssets.forEach(k => { if (loaded.raw[k]?.divsMissing) notices.push({ type: 'warning', text: `${k}: 배당 데이터를 받지 못해 배당 재투자가 누락되었습니다 (API: ${loaded.raw[k].source}).` }); });
    if (!FactorData.available()) notices.push({ type: 'warning', text: 'quant_factor_db.js 가 없어 SPMO/IWM 팩터 백필, 공식 Fama-French 회귀, 실측 무위험금리를 사용할 수 없습니다.' });
    if (calendar === 'KR') notices.push({ type: 'info', text: '모든 자산이 국내 자산이므로 한국 거래일 달력으로 계산했습니다.' });
    if (config.taxEnabled) {
      const harvestTxt = config.taxHarvest !== false ? '·연말 250만 절세 재매수 ON(결제일 기준 T+1/T+2 반영, 연말 2~3영업일 전 실행)' : '·연말 절세 재매수 OFF';
      notices.push({ type: 'info', text: `세후 모드: 배당 원천징수(미국 15% / 국내 15.4%), 해외자산 양도세(FIFO·연 250만 공제${harvestTxt}), 최종 청산 시 수수료·거래세·환전비용·양도세를 반영했습니다. (해외 양도세 납부 시점은 익년 5월이 아닌 당해 연말 즉시 차감으로 단순화)` });
      if (results) {
        const over = Object.values(results).filter(r => (r.maxAnnualDivKrw || 0) > 20_000_000);
        if (over.length) {
          notices.push({ type: 'warning', text: `[금융소득종합과세 주의] ${over.map(r => `${r.ticker}(연 최대 세전 배당 ${QuantUtils.formatKRW(r.maxAnnualDivKrw)})`).join(', ')} — 연 2,000만 원 초과 구간으로 종합소득 누진세(최대 49.5%) 대상이나, 본 시뮬레이터는 단일 원천징수(15%/15.4%)만 반영하므로 실제 세후 성과는 더 낮을 수 있습니다.` });
        }
      }
    }
    if (strategyAssets.some(k => !QuantUtils.isDomestic(k)) && strategyAssets.some(k => QuantUtils.isDomestic(k))) {
      notices.push({ type: 'info', text: '[시차·거래일 안내] 한·미 혼합 전략은 미국 거래일 달력 기준으로 국내 종가를 전일 유지하며, 서울(15:30 KST)·뉴욕 마감 시차로 인해 일간 변동성과 상관관계가 실제보다 소폭 낮게 측정될 수 있습니다.' });
    }
    if (strategyAssets.some(k => QuantUtils.isDomestic(k))) {
      notices.push({ type: 'info', text: '[국내 비용 기준] 국내 자산 매매수수료는 온라인 기준 최대 0.015%(수수료 0% 선택 시 0%)를, 국내 개별주 매도 거래세는 연도별 코스피 세율(2019 이전 0.30% → 2025년 0.15% → 2026년 0.20%)을 적용했습니다.' });
    }
    notices.push({ type: 'info', text: '무위험금리 기준: 원화 성과지표(샤프·소티노·트레이너·페인·종합점수)는 한국 CD91/기준금리 연도별 추정치를, 달러 Fama-French 회귀·미국 레버리지 ETF 차입비용은 미국 T-Bill을 사용합니다.' });
    if (strategyAssets.includes('GGLL') && ctx.dates[s] < '2024-04-02') {
      notices.push({ type: 'info', text: 'GGLL 구조 안내: 2022-10 ~ 2024-04-01 실제 거래 구간은 출시 당시 1.5배 레버리지였으며 2024-04-02부터 2.0배로 전환되었습니다. 2022-10 이전 백필 구간은 현행 2.0배 규격으로 역산했습니다.' });
    }
    if (strategyAssets.some(k => (TICKER_UNIVERSE[k]?.category === 'us_top' || TICKER_UNIVERSE[k]?.category === 'kr_top') && k !== 'KOSPI')) {
      notices.push({ type: 'info', text: '생존 편향 안내: 개별 종목 목록은 현재 생존한 시가총액 상위 기업으로 구성되어 있어 과거 장기 수익률이 시장 전체 평균보다 높게 보일 수 있습니다.' });
    }
  }

  static renderNotices(notices) {
    const box = document.getElementById('dataNotices');
    if (!box) return;
    if (!notices.length) { box.innerHTML = ''; box.classList.add('hidden'); return; }
    const color = { error: 'text-rose-300', warning: 'text-amber-300', info: 'text-slate-300' };
    const icon = { error: '⛔', warning: '⚠️', info: 'ℹ️' };
    box.classList.remove('hidden');
    box.innerHTML = `
      <div class="flex items-center justify-between mb-1.5">
        <span class="font-bold text-slate-200 text-xs">📌 데이터 및 계산 방식 안내 (${notices.length})</span>
        <button id="closeNoticesBtn" class="text-slate-400 hover:text-slate-100 text-sm px-1" aria-label="안내 닫기">×</button>
      </div>
      <ul class="space-y-1">${notices.map(n => `<li class="${color[n.type] || 'text-slate-300'} leading-relaxed">${icon[n.type] || ''} ${QuantUtils.escapeHTML(n.text)}</li>`).join('')}</ul>`;
    document.getElementById('closeNoticesBtn')?.addEventListener('click', () => box.classList.add('hidden'));
  }

  /* ------------------------------------------------------------ 대시보드 */
  static renderDashboard(resultsAll, taxEnabled) {
    const esc = QuantUtils.escapeHTML;
    const th = document.getElementById('thFinalValLabel');
    if (th) th.textContent = taxEnabled ? '세후 청산 평가금' : '세전 평가금';
    // '실데이터만 보기' 필터는 성과표뿐 아니라 상위 카드·FF 표·차트·CSV 에 함께 적용
    const results = this.filterResults(resultsAll);
    const list = Object.values(results);
    const cards = document.getElementById('summaryCards');
    if (list.length === 0) {
      const msg = '표시할 100% 실데이터 전략이 없습니다. 필터를 해제하거나 시작 월을 조정하세요.';
      cards.innerHTML = `<div class="col-span-full bg-slate-900 p-4 rounded-xl border border-slate-800 text-xs text-slate-400">${msg}</div>`;
      const ffBody = document.getElementById('ffTableBody');
      if (ffBody) ffBody.innerHTML = `<tr><td colspan="10" class="px-4 py-6 text-slate-400"><div class="table-note">${msg}</div></td></tr>`;
      this.renderSummaryTableBody(resultsAll);
      ['heatmapTickerSelect', 'scoreTickerSelect'].forEach(id => { const sel = document.getElementById(id); if (sel) sel.innerHTML = ''; });
      this.selectedMcTicker = null;
      this.hideChartNote();
      if (this.chartInstance) { this.chartInstance.destroy(); this.chartInstance = null; }
      const hb = document.getElementById('heatmapTableBody');
      if (hb) hb.innerHTML = `<tr><td colspan="14" class="px-3 py-6 text-slate-500 text-left"><div class="table-note">${msg}</div></td></tr>`;
      // 숨긴 합성 전략의 5축 점수 카드·몬테카를로 대상 목록이 남지 않게 함께 비운다
      const sg = document.getElementById('scoreCardsGrid');
      if (sg) sg.innerHTML = `<div class="col-span-full text-xs text-slate-400 text-center py-6">${msg}</div>`;
      const se = document.getElementById('scoreExplanationBox');
      if (se) se.innerHTML = '';
      const sb = document.getElementById('scoreStabilityBox');
      if (sb) sb.innerHTML = '';
      const seb = document.getElementById('scoreErrorBox');
      if (seb) seb.innerHTML = '';
      if (this.activeTab === 'montecarlo') this.updateMcDescription();
      return;
    }
    const first = list[0];
    const invVals = list.map(r => r.investedKrw);
    const minInv = Math.min(...invVals), maxInv = Math.max(...invVals);
    const diffInv = Math.abs(maxInv - minInv) > 1000;
    const invTitle = diffInv ? '총 투입 원금 (전략별 상이)' : '총 투입 원금';
    const invMain = diffInv
      ? `${QuantUtils.formatKRW(minInv)} ~ ${QuantUtils.formatKRW(maxInv)}`
      : QuantUtils.formatKRW(first.investedKrw);
    const palette = ['#34d399', '#60a5fa', '#f87171', '#c084fc', '#fb923c', '#38bdf8'];
    const byScore = (a, b) => b.score - a.score;
    const grp = this.splitByRank(list);
    const top = grp.ranked.slice().sort(byScore).concat(grp.unranked.slice().sort(byScore)).slice(0, 3);
    const synthChip = (r) => r.rankEligible === false
      ? `<span class="text-[9px] bg-rose-950/80 text-rose-300 border border-rose-800/70 px-1 py-0.5 rounded whitespace-nowrap" title="상장 이전 모델 추정 구간 비중이 커서 실데이터 전략과 순위를 매기지 않습니다">모델 추정 ${Math.round((r.factorSynthRatio || 0) * 100)}% · 순위 제외</span>`
      : ((r.synthRatio || 0) > 0.005 ? `<span class="text-[9px] bg-cyan-950/90 text-cyan-300 border border-cyan-800/70 px-1 py-0.5 rounded whitespace-nowrap">합성 ${Math.round(r.synthRatio * 100)}%</span>` : '');
    cards.innerHTML = `
      <div class="bg-slate-900 p-3.5 sm:p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
        <div><span class="text-xs text-slate-400 font-semibold block">${invTitle}</span>
        <div class="${diffInv ? 'text-sm sm:text-base' : 'text-lg sm:text-xl'} font-bold mt-1 text-slate-100">${invMain}</div></div>
        <div class="text-[11px] text-slate-500 mt-2">검증 기간: ${esc(this.currentDates[0])} ~ ${esc(this.currentDates[this.currentDates.length - 1])}</div>
      </div>` + top.map((r, i) => `
      <div class="bg-slate-900 p-3.5 sm:p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
        <div>
          <div class="flex items-center justify-between gap-2 mb-1">
            <span class="text-xs font-bold truncate ${r.isMix ? 'text-amber-400' : 'text-slate-200'}" title="${esc(r.ticker)}">${i === 0 && r.rankEligible !== false ? '🏆 ' : ''}${esc(r.ticker)}</span>
            <span class="shrink-0 flex items-center gap-1">${synthChip(r)}${r.rankEligible === false
              ? `<span class="text-[10px] bg-slate-800 text-slate-300 font-bold px-1.5 py-0.5 rounded border border-slate-600" title="모델 추정 구간이 포함된 참고 점수">추정 ${r.score}점</span>`
              : `<span class="text-[10px] bg-amber-500/20 text-amber-300 font-bold px-1.5 py-0.5 rounded border border-amber-500/30">${r.score}점</span>`}</span>
          </div>
          <div class="text-base sm:text-lg font-bold mt-1 flex items-baseline gap-1.5 flex-wrap" style="color:${r.isMix ? '#f59e0b' : palette[i % palette.length]}">
            <span>${QuantUtils.formatKRW(r.finalVal)}</span>
            <span class="text-xs font-normal text-slate-300">(${r.cumulativeReturn >= 0 ? '+' : ''}${r.cumulativeReturn.toFixed(1)}%)</span>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] mt-3 pt-2.5 border-t border-slate-800">
          <span class="text-cyan-400 font-semibold">XIRR: ${r.annualizedXIRR >= 0 ? '+' : ''}${r.annualizedXIRR.toFixed(1)}%</span>
          <span class="text-amber-400 font-semibold">소티노: ${r.sortino.toFixed(2)}</span>
          <span class="text-rose-400 font-semibold">MDD: ${this.fmtMdd(r.twrMdd)}</span>
          <span class="text-rose-300 font-semibold">Ulcer: ${r.ulcerIndex.toFixed(1)}</span>
        </div>
      </div>`).join('');

    this.renderFFTable(results);
    this.renderSummaryTableBody(results);
    const tickers = Object.keys(results);
    ['heatmapTickerSelect', 'scoreTickerSelect'].forEach(id => {
      const sel = document.getElementById(id);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = tickers.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
      if (tickers.includes(prev)) sel.value = prev;
    });
    if (!this.selectedMcTicker || !tickers.includes(this.selectedMcTicker)) this.selectedMcTicker = tickers[0];
    this.switchChartTab(this.activeTab);
  }

  static fmtFactor(d, isAlpha = false) {
    if (!d) return '<span class="text-slate-600">-</span>';
    const v = isAlpha ? `${d.beta >= 0 ? '+' : ''}${d.beta.toFixed(2)}%` : d.beta.toFixed(2);
    const t = isFinite(d.tStat) ? `<span class="text-[10px] text-slate-500 ml-1">t=${d.tStat.toFixed(1)}</span>` : '';
    return `${v}<span class="text-amber-300">${d.stars}</span>${t}`;
  }

  static renderFFTable(results) {
    const body = document.getElementById('ffTableBody');
    const esc = QuantUtils.escapeHTML;
    body.innerHTML = Object.values(results).map(r => {
      const d = r.ff.factorDetails || {};
      return `
      <tr class="hover:bg-slate-800/40 border-b border-slate-800/60 ${r.isMix ? 'bg-amber-950/20' : ''}">
        <td class="px-2.5 py-2.5 font-bold ${r.isMix ? 'text-amber-400' : 'text-slate-200'} sticky left-0 z-10 bg-slate-950 sticky-col-shadow max-w-[125px] sm:max-w-none truncate" title="${esc(r.ticker)}">${esc(r.ticker)}</td>
        <td class="px-3 py-2.5 text-purple-400 font-bold whitespace-nowrap font-num">${this.fmtFactor(d['Alpha'], true)}</td>
        <td class="px-3 py-2.5 text-slate-300 whitespace-nowrap font-num">${this.fmtFactor(d['MKT-RF'])}</td>
        <td class="px-3 py-2.5 text-emerald-400 whitespace-nowrap font-num">${this.fmtFactor(d['SMB'])}</td>
        <td class="px-3 py-2.5 text-amber-400 whitespace-nowrap font-num">${this.fmtFactor(d['HML'])}</td>
        <td class="px-3 py-2.5 text-sky-300 whitespace-nowrap font-num">${this.fmtFactor(d['RMW'])}</td>
        <td class="px-3 py-2.5 text-lime-300 whitespace-nowrap font-num">${this.fmtFactor(d['CMA'])}</td>
        <td class="px-3 py-2.5 text-cyan-400 whitespace-nowrap font-num">${this.fmtFactor(d['MOM'])}</td>
        <td class="px-3 py-2.5 text-slate-400 whitespace-nowrap font-num">${r.ff.rSquared.toFixed(2)}</td>
        <td class="px-3 py-2.5 text-[10px] text-slate-500 whitespace-nowrap">${esc(r.ff.modelType)} · n=${r.ff.nObs}</td>
      </tr>`;
    }).join('');
  }

  static handleSort(field) {
    if (this.sortField === field) this.sortOrder = this.sortOrder === 'asc' ? 'desc' : 'asc';
    else {
      this.sortField = field;
      const ascFields = ['twrMdd', 'ulcerIndex', 'cvar95', 'trackingError', 'ticker', 'costs'];
      this.sortOrder = ascFields.includes(field) ? 'asc' : 'desc';
    }
    if (this.currentResults) this.renderSummaryTableBody(this.currentResults);
  }

  static updateSortIcons() {
    document.querySelectorAll('[data-sort-icon]').forEach(sp => {
      sp.textContent = sp.dataset.sortIcon === this.sortField ? (this.sortOrder === 'asc' ? ' ▲' : ' ▼') : '';
    });
  }

  static renderSummaryTableBody(results) {
    const body = document.getElementById('summaryTableBody');
    const esc = QuantUtils.escapeHTML;
    const f = this.sortField, dir = this.sortOrder === 'asc' ? 1 : -1;
    // MDD 는 음수이므로 절대값 기준 정렬(오름차순 = 낙폭 작은 순)
    const val = (r) => f === 'twrMdd' ? Math.abs(r.twrMdd) : (f === 'costs' ? (r.taxesPaid + r.divTaxKrw + r.feesPaid) : r[f]);
    const arrAll = Object.values(results).sort((a, b) => {
      const va = val(a), vb = val(b);
      const badA = va === null || va === undefined || (typeof va === 'number' && !isFinite(va));
      const badB = vb === null || vb === undefined || (typeof vb === 'number' && !isFinite(vb));
      if (badA && badB) return 0;
      if (badA) return 1;
      if (badB) return -1;
      if (typeof va === 'string') return dir * va.localeCompare(vb);
      return dir * (va - vb);
    });
    const arr = this.hideSynthetic ? arrAll.filter(r => (r.synthRatio || 0) < 0.005) : arrAll;
    this.updateSortIcons();
    if (this.hideSynthetic && arr.length === 0) {
      body.innerHTML = '<tr><td colspan="17" class="px-4 py-6 text-slate-400"><div class="table-note">표시할 100% 실데이터 전략이 없습니다. 필터를 해제하거나 시작 월을 조정하세요.</div></td></tr>';
      return;
    }
    const start = this.currentDates[0];
    const grp = this.splitByRank(arr);
    const rowHtml = (r) => {
      let badge;
      if (r.isMix) {
        const hasSynth = r.synthMeta && r.synthMeta.length > 0;
        badge = `<span class="text-[9px] bg-amber-950 text-amber-300 px-1 py-0.5 rounded border border-amber-700">믹스 · ${esc(MixStore.FREQ_LABEL[r.rebalanceFreq] || r.rebalanceFreq)}${hasSynth ? ' · 합성포함' : ''}</span>`;
      } else {
        const sm = r.synthMeta && r.synthMeta[0];
        if (sm) {
          const realDisp = sm.realDate.slice(0, 7) === start.slice(0, 7) ? sm.realDate : sm.realDate.slice(0, 7);
          badge = `<span class="text-[9px] bg-cyan-950/80 text-cyan-300 px-1 py-0.5 rounded border border-cyan-800/50"><span class="hidden sm:inline">합성 포함 (</span>실데이터 ${esc(realDisp)}~<span class="hidden sm:inline">)</span></span>`;
        } else {
          badge = '<span class="text-[9px] bg-emerald-950/80 text-emerald-400 px-1 py-0.5 rounded border border-emerald-800/50">실제 데이터</span>';
        }
      }
      const alloc = r.isMix ? Object.entries(r.allocations).map(([t, w]) => `${t} ${w}%`).join(' · ') : r.name;
      const treynorCell = (r.treynor === null || r.treynor === undefined) ? '<span class="text-slate-600">-</span>' : r.treynor.toFixed(1);
      return `
      <tr class="hover:bg-slate-800/40 border-b border-slate-800/60 ${r.isMix ? 'bg-amber-950/30' : ''}">
        <td class="px-2.5 py-3 sticky left-0 z-10 bg-slate-950 sticky-col-shadow max-w-[125px] sm:max-w-none">
          <div class="flex flex-col gap-0.5 overflow-hidden">
            <span class="text-xs sm:text-sm font-bold truncate ${r.isMix ? 'text-amber-400' : 'text-slate-100'}" title="${esc(r.ticker)}">${esc(r.ticker)}</span>
            <div class="truncate">${badge}</div>
            <span class="text-[10px] ${r.isMix ? 'text-amber-300/90' : 'text-slate-400'} truncate block" title="${esc(alloc)}">${esc(alloc)}</span>
          </div>
        </td>
        <td class="px-3 py-3 whitespace-nowrap">${r.rankEligible === false
          ? `<span class="bg-slate-800 text-slate-300 px-2 py-0.5 rounded-md border border-slate-600 font-num font-bold" title="모델 추정 구간이 포함된 참고 점수 — 실데이터 전략과 순위를 매기지 않습니다">추정 ${r.score}점</span><span class="block text-[9px] text-rose-300/90 mt-0.5">모델 추정 ${Math.round((r.factorSynthRatio || 0) * 100)}% · 순위 제외</span>${this.subScoreTag(r)}`
          : `<span class="bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded-md border border-amber-700/60 font-num font-bold">${r.score}점</span>${this.vsBaselineTag(r)}${this.subScoreTag(r)}${(r.synthRatio || 0) > 0.005 ? `<span class="block text-[9px] text-cyan-300/90 mt-0.5">${(r.factorSynthRatio || 0) > 0.005 ? `합성 ${Math.round(r.synthRatio * 100)}% (모델 ${Math.round(r.factorSynthRatio * 100)}%)` : `지수 추종 합성 ${Math.round(r.synthRatio * 100)}%`}</span>` : ''}`}</td>
        <td class="px-3 py-3 whitespace-nowrap font-num text-slate-300">${QuantUtils.formatKRW(r.investedKrw)}</td>
        <td class="px-3 py-3 font-bold text-emerald-400 whitespace-nowrap font-num">${QuantUtils.formatKRW(r.finalVal)}</td>
        <td class="px-3 py-3 whitespace-nowrap font-num text-slate-400" title="세금 ${QuantUtils.formatKRW(r.taxesPaid + r.divTaxKrw)}(배당세 ${QuantUtils.formatKRW(r.divTaxKrw)}${r.sellTaxKrw > 0 ? ` · 증권거래세 ${QuantUtils.formatKRW(r.sellTaxKrw)}` : ''} 포함) · 수수료·환전비용 ${QuantUtils.formatKRW(r.feesPaid)}">${QuantUtils.formatKRW(r.taxesPaid + r.divTaxKrw + r.feesPaid)}<span class="block text-[9px] text-slate-500 mt-0.5">세금 ${QuantUtils.formatKRW(r.taxesPaid + r.divTaxKrw)} · 비용 ${QuantUtils.formatKRW(r.feesPaid)}</span></td>
        <td class="px-3 py-3 ${r.annualizedXIRR >= 0 ? 'text-cyan-400' : 'text-rose-400'} font-bold whitespace-nowrap font-num">${r.annualizedXIRR >= 0 ? '+' : ''}${r.annualizedXIRR.toFixed(2)}%</td>
        <td class="px-3 py-3 text-slate-200 whitespace-nowrap font-num">${r.twrCagr.toFixed(2)}%</td>
        <td class="px-3 py-3 text-amber-400 font-bold whitespace-nowrap font-num">${r.sharpe.toFixed(2)}</td>
        <td class="px-3 py-3 text-amber-300 whitespace-nowrap font-num">${r.sortino.toFixed(2)}</td>
        <td class="px-3 py-3 text-cyan-300 whitespace-nowrap font-num">${treynorCell}</td>
        <td class="px-3 py-3 text-emerald-300 whitespace-nowrap font-num">${r.omega.toFixed(2)}</td>
        <td class="px-3 py-3 text-rose-300 whitespace-nowrap font-num">${r.painRatio.toFixed(2)}</td>
        <td class="px-3 py-3 text-slate-400 whitespace-nowrap font-num">${r.trackingError.toFixed(2)}%</td>
        <td class="px-3 py-3 text-emerald-400 whitespace-nowrap font-num">${r.informationRatio.toFixed(2)}</td>
        <td class="px-3 py-3 text-rose-300 whitespace-nowrap font-num">${r.ulcerIndex.toFixed(2)}</td>
        <td class="px-3 py-3 text-rose-400 whitespace-nowrap font-num">${r.cvar95 >= 0 ? '-' : '+'}${Math.abs(r.cvar95).toFixed(2)}%</td>
        <td class="px-3 py-3 text-rose-500 font-bold whitespace-nowrap font-num">${this.fmtMdd(r.twrMdd)}</td>
      </tr>`;
    };
    const divider = grp.unranked.length
      ? `<tr class="bg-rose-950/20 border-y border-rose-900/50"><td colspan="17" class="px-3 py-2 text-[11px] text-rose-200 leading-relaxed"><div class="table-note">🧪 <b>모델 추정 포함 (순위 비교 제외)</b> — 아래 전략은 상장 이전 구간을 팩터 회귀·레버리지 수식·듀레이션 모델·비슷한 다른 지수로 추정한 비중이 ${Math.round(GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX * 100)}% 이상이라, ${grp.ranked.length ? '위 실데이터 전략과 같은 줄에서 순위를 매기지 않습니다' : '이번 결과에는 순위를 매길 실데이터 전략이 없어 순위를 표시하지 않습니다'}. 점수와 수익률은 추정치가 섞인 참고값입니다.</div></td></tr>`
      : '';
    body.innerHTML = grp.ranked.map(rowHtml).join('') + divider + grp.unranked.map(rowHtml).join('');
  }

  /* ------------------------------------------------------------ 차트/탭 */
  static switchChartTab(tab) {
    this.activeTab = tab;
    const tabs = { portfolio: 'btnTabPortfolio', underwater: 'btnTabUnderwater', heatmap: 'btnTabHeatmap', score_breakdown: 'btnTabScore', rolling: 'btnTabRolling', montecarlo: 'btnTabMonteCarlo' };
    Object.entries(tabs).forEach(([k, id]) => {
      const b = document.getElementById(id);
      if (b) b.className = `px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${k === tab ? 'bg-emerald-500 text-slate-950 shadow' : 'bg-slate-800/90 text-slate-400 hover:text-slate-200'}`;
    });
    const canvas = document.getElementById('chartCanvasContainer');
    const heat = document.getElementById('heatmapContainer');
    const score = document.getElementById('scoreBreakdownContainer');
    const desc = document.getElementById('chartTabDescription');
    canvas.classList.toggle('hidden', tab === 'heatmap' || tab === 'score_breakdown');
    heat.classList.toggle('hidden', tab !== 'heatmap');
    score.classList.toggle('hidden', tab !== 'score_breakdown');
    const descs = {
      portfolio: '평가금(로그 스케일) · 입금 포함',
      underwater: '고점 대비 낙폭 — 시간가중수익률(TWR) 기준 (입금 효과 제외)',
      heatmap: '월별 시간가중수익률(TWR) 및 연간 YTD',
      score_breakdown: '5축 퀀트 점수 분해 (축별 기여도 합 = 총점)',
      rolling: '3년 롤링 샤프 비율'
    };
    this.hideChartNote();
    if (tab === 'montecarlo') this.updateMcDescription();
    else if (desc) desc.textContent = descs[tab] || '';
    if (!this.currentResults) return;
    if (tab === 'heatmap') this.renderHeatmapView();
    else if (tab === 'score_breakdown') this.renderScoreBreakdownView();
    else this.renderChart();
  }

  static updateMcDescription() {
    const desc = document.getElementById('chartTabDescription');
    if (!desc) return;
    if (!this.currentResults) { desc.textContent = '10,000회 시뮬레이션 (P5 / P50 / P95)'; return; }
    const esc = QuantUtils.escapeHTML;
    const tickers = Object.keys(this.visibleResults() || {});
    if (!tickers.length) { desc.textContent = '표시할 100% 실데이터 전략이 없습니다 (실데이터만 보기 필터).'; return; }
    if (!tickers.includes(this.selectedMcTicker)) this.selectedMcTicker = tickers[0];
    desc.innerHTML = `<span class="mr-1 text-slate-400 shrink-0">대상:</span>
      <select id="mcTickerSelect" aria-label="몬테카를로 대상 선택" class="bg-slate-950 text-emerald-400 font-bold text-xs rounded-lg border border-slate-700 px-2.5 py-1 min-w-0 max-w-full">
        ${tickers.map(t => `<option value="${esc(t)}" ${t === this.selectedMcTicker ? 'selected' : ''}>${esc(t)}</option>`).join('')}
      </select>`;
    document.getElementById('mcTickerSelect').addEventListener('change', (ev) => { this.selectedMcTicker = ev.target.value; this.renderChart(); });
  }

  /** 차트 영역이 휴대폰 너비인지 (캔버스 안의 글자는 줄바꿈되지 않고 눌리거나 잘리므로 따로 처리) */
  static isNarrowChart() {
    return (document.getElementById('chartCanvasContainer')?.clientWidth || 1024) < 480;
  }

  static hideChartNote() {
    const note = document.getElementById('chartNote');
    if (note) { note.innerHTML = ''; note.classList.add('hidden'); }
  }

  static legendLabels(narrow) {
    return { color: '#94a3b8', font: { size: narrow ? 10 : 11 }, boxWidth: narrow ? 14 : 40, padding: narrow ? 7 : 10 };
  }

  /** 로그 축 눈금: 값 범위에 맞는 대표 눈금만 남겨 숫자가 겹치지 않게 함 (범위 1,000배 초과 1·3, 30배 초과 1·2·5 …) */
  static logTick(series, fmt) {
    let lo = Infinity, hi = 0;
    series.forEach(a => a.forEach(v => { if (v > 0) { if (v < lo) lo = v; if (v > hi) hi = v; } }));
    const span = hi > 0 ? hi / lo : 1;
    const keep = span > 1000 ? [1, 3] : span > 30 ? [1, 2, 5] : span > 3 ? [1, 2, 3, 5, 7] : [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9];
    return (v) => {
      const m = v / Math.pow(10, Math.floor(Math.log10(v) + 1e-9));
      return keep.some(k => Math.abs(m - k) < 1e-6) ? fmt(v) : null;
    };
  }

  /** MDD 표시 — -99.97% 가 '-100.0%'(전액 손실)로 반올림돼 보이지 않게 함 */
  static fmtMdd(v) { return `${v.toFixed(v <= -99.95 && v > -100 ? 2 : 1)}%`; }

  static legendName(name, narrow) {
    const ch = Array.from(String(name));
    const max = narrow ? 20 : 60;
    return ch.length > max ? `${ch.slice(0, max - 1).join('')}…` : ch.join('');
  }

  static renderChart() {
    this.hideChartNote();
    const note = document.getElementById('chartNote');
    const results = this.visibleResults();
    const dates = this.currentDates;
    if (!results || !Object.keys(results).length || !dates.length) return;
    const ctx = document.getElementById('quantChart').getContext('2d');
    const palette = ['#34d399', '#60a5fa', '#f87171', '#c084fc', '#fb923c', '#38bdf8', '#a3e635', '#f472b6', '#facc15', '#2dd4bf'];
    const list = Object.values(results);
    const step = Math.max(1, Math.floor(dates.length / 400));
    const idx = [];
    for (let i = 0; i < dates.length; i += step) idx.push(i);
    if (idx[idx.length - 1] !== dates.length - 1) idx.push(dates.length - 1);
    let type = 'line', labels = [], datasets = [], scales = {};
    const narrow = this.isNarrowChart();
    const nm = (r) => this.legendName(r.ticker, narrow);
    let plugins = { legend: { labels: this.legendLabels(narrow) } };
    const tickColor = '#64748b', grid = { color: '#1e293b' };

    if (this.activeTab === 'portfolio') {
      labels = idx.map(i => dates[i]);
      const diffInv = list.some(r => Math.abs(r.investedKrw - list[0].investedKrw) > 1000);
      datasets.push({ label: diffInv ? `총 투입 원금 (${nm(list[0])} 기준)` : '총 투입 원금', data: idx.map(i => list[0].investedSeries[i] || null), borderColor: '#475569', borderDash: [3, 3], pointRadius: 0, borderWidth: 1.5 });
      list.forEach((r, k) => datasets.push({
        label: `${nm(r)} (XIRR ${r.annualizedXIRR.toFixed(1)}%)`, data: idx.map(i => r.portfolioValues[i] > 0 ? r.portfolioValues[i] : null),
        borderColor: palette[k % palette.length], borderWidth: r.isMix ? 2.5 : 1.5, pointRadius: 0
      }));
      plugins.tooltip = { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw == null ? '-' : QuantUtils.formatKRW(c.raw)}` } };
      scales = { x: { grid, ticks: { color: tickColor, maxTicksLimit: 8 } }, y: { type: 'logarithmic', grid, ticks: { color: tickColor, callback: this.logTick(datasets.map(d => d.data), v => QuantUtils.formatKRW(v)) } } };
    } else if (this.activeTab === 'underwater') {
      labels = idx.map(i => dates[i]);
      list.forEach((r, k) => {
        // 점을 솎아 그려도 최저점이 빠지지 않게 구간마다 가장 깊은 낙폭을 표시 (범례 MDD 와 그래프 저점이 일치)
        let peak = 0;
        const dd = new Float64Array(r.twrSeries.length);
        for (let i = 0; i < r.twrSeries.length; i++) { if (r.twrSeries[i] > peak) peak = r.twrSeries[i]; dd[i] = peak > 0 ? (r.twrSeries[i] / peak - 1) * 100 : 0; }
        datasets.push({ label: `${nm(r)} (MDD ${this.fmtMdd(r.twrMdd)})`, data: idx.map((i, q) => { let m = dd[i]; for (let j = i + 1; j < (idx[q + 1] ?? 0); j++) if (dd[j] < m) m = dd[j]; return Math.round(m * 100) / 100; }), borderColor: palette[k % palette.length], backgroundColor: 'rgba(244,63,94,0.04)', fill: true, borderWidth: r.isMix ? 2.5 : 1.5, pointRadius: 0 });
      });
      plugins.tooltip = { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw == null ? '-' : c.raw.toFixed(2) + '%'}` } };
      scales = { x: { grid, ticks: { color: tickColor, maxTicksLimit: 8 } }, y: { grid, max: 0, ticks: { color: '#f87171', callback: v => v.toFixed(0) + '%' } } };
    } else if (this.activeTab === 'rolling') {
      const ref = list.find(r => r.rollingSharpe.length) || list[0];
      labels = ref.rollingSharpe.map(x => x.date);
      list.forEach((r, k) => { if (r.rollingSharpe.length) datasets.push({ label: nm(r), data: r.rollingSharpe.map(x => x.sharpe), borderColor: palette[k % palette.length], borderWidth: r.isMix ? 2.5 : 1.5, pointRadius: 0 }); });
      if (!datasets.length) plugins.title = { display: true, text: '3년 이상 기간에서 계산됩니다', color: '#94a3b8' };
      plugins.tooltip = { callbacks: { label: (c) => ` ${c.dataset.label}: ${c.raw == null ? '-' : c.raw.toFixed(2)}` } };
      scales = { x: { grid, ticks: { color: tickColor, maxTicksLimit: 8 } }, y: { grid, ticks: { color: tickColor } } };
    } else if (this.activeTab === 'montecarlo') {
      const r = results[this.selectedMcTicker] || list[0];
      const mc = r.monteCarlo;
      const mcActive = !!(mc && mc.active !== false && mc.p50 > 0);
      if (!mcActive) {
        type = 'bar';
        labels = [];
        datasets = [];
        plugins = {
          legend: { display: false },
          title: { display: true, text: '몬테카를로 시뮬레이션은 최소 2개월 이상 기간에서 계산됩니다', color: '#94a3b8', font: { size: 12 } }
        };
        scales = { x: { grid, ticks: { color: tickColor } }, y: { grid, ticks: { color: tickColor } } };
      } else {
        const actPct = mc.actualPercentile ?? 50;
        const pctLabel = actPct >= 99.5 ? '상위 0.5% 이내' : `상위 ${(100 - actPct).toFixed(0)}%`;
        const taxTag = mc.afterTax ? '세후 청산 기준' : '세전 기준';
        const pathTag = (mc.fanChart && mc.afterTax)
          ? (mc.fanChart.afterTaxPoint ? '경로는 청산세 전 평가금 · 마지막 \'세후 청산\' 지점 = 세후 P5/P50/P95' : '경로 차트는 청산세 전 평가금')
          : '';
        // Chart.js 제목은 한 줄로 길면 잘리므로 의미 단위로 여러 줄 배열로 전달
        const titleText = [
          `Stationary Bootstrap (평균 ${mc.blockLen || 6}개월 블록, ${(mc.iterations || 10000).toLocaleString()}회 · ${taxTag})`,
          `원금손실 확률 ${(mc.lossProb ?? 0).toFixed(1)}% · 실제 결과 ${pctLabel} · 경로 MDD(월말) 중앙 -${(mc.mddP50 ?? 0).toFixed(1)}% / 하위5% -${(mc.mddP95 ?? 0).toFixed(1)}%`,
          pathTag,
          '과거 월수익 재표본 — 2~3년 초장기 하락장 지속성은 과소평가 가능'
        ].filter(Boolean);
        // 휴대폰: 캔버스 제목은 한 줄에 눌려 읽을 수 없으므로 차트 아래 본문으로 표시
        if (narrow && note) {
          note.innerHTML = titleText.map(x => `<div>• ${QuantUtils.escapeHTML(x)}</div>`).join('');
          note.classList.remove('hidden');
        }
        if (mc.fanChart) {
          const fc = mc.fanChart;
          labels = fc.labels;
          datasets = [
            { label: 'P5 (하위 5%)', data: fc.p5, borderColor: 'rgba(248,113,113,0.75)', borderWidth: 1.5, pointRadius: 0, fill: false },
            { label: 'P25', data: fc.p25, borderColor: 'rgba(251,191,36,0.45)', backgroundColor: 'rgba(248,113,113,0.10)', borderWidth: 1, pointRadius: 0, fill: 0 },
            { label: 'P50 (중앙값)', data: fc.p50, borderColor: '#34d399', backgroundColor: 'rgba(52,211,153,0.16)', borderWidth: 2.5, pointRadius: 0, fill: 1 },
            { label: 'P75', data: fc.p75, borderColor: 'rgba(56,189,248,0.45)', backgroundColor: 'rgba(52,211,153,0.16)', borderWidth: 1, pointRadius: 0, fill: 2 },
            { label: 'P95 (상위 5%)', data: fc.p95, borderColor: 'rgba(96,165,250,0.75)', backgroundColor: 'rgba(96,165,250,0.10)', borderWidth: 1.5, pointRadius: 0, fill: 3 }
          ];
          if (fc.actual) datasets.push({ label: fc.afterTaxPoint ? '실제 역사적 경로 (청산세 전 · 끝점 세후)' : '실제 역사적 경로 (청산세 전)', data: fc.actual, borderColor: '#f59e0b', borderDash: [4, 3], borderWidth: 2, pointRadius: 0, fill: false });
          if (fc.invested) datasets.push({ label: '투입 원금', data: fc.invested, borderColor: '#64748b', borderDash: [2, 2], borderWidth: 1.2, pointRadius: 0, fill: false });
          const allPos = fc.p5.every(v => v > 0) && (!fc.actual || fc.actual.every(v => v > 0)) && (!fc.invested || fc.invested.every(v => v > 0));
          const minPos = allPos ? Math.min(...fc.p5, ...(fc.invested || fc.p5)) : 0;
          const maxP95 = Math.max(...fc.p95);
          const useLog = allPos && minPos > 0 && (maxP95 / minPos > 25);
          plugins = {
            legend: { labels: this.legendLabels(narrow) },
            title: { display: !narrow, text: titleText, color: '#94a3b8', font: { size: 11 } },
            tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${QuantUtils.formatKRW(c.raw)}` } }
          };
          scales = {
            x: { grid, ticks: { color: tickColor, maxTicksLimit: 10 } },
            y: useLog
              ? { type: 'logarithmic', grid, ticks: { color: tickColor, callback: this.logTick(datasets.map(d => d.data), v => QuantUtils.formatKRW(v)) } }
              : { grid, beginAtZero: true, ticks: { color: tickColor, callback: v => QuantUtils.formatKRW(v) } }
          };
        } else {
          type = 'bar';
          labels = ['투입 원금', '하위 5%', '중앙값', '상위 5%'];
          datasets = [{ data: [r.investedKrw, mc.p5, mc.p50, mc.p95], backgroundColor: ['#475569', '#f87171', '#34d399', '#60a5fa'] }];
          plugins = {
            legend: { display: false },
            title: { display: !narrow, text: titleText, color: '#94a3b8', font: { size: 11 } },
            tooltip: { callbacks: { label: (c) => ` ${QuantUtils.formatKRW(c.raw)}` } }
          };
          scales = { x: { grid, ticks: { color: '#94a3b8' } }, y: { grid, ticks: { color: tickColor, callback: v => QuantUtils.formatKRW(v) } } };
        }
      }
    }
    if (this.chartInstance) { this.chartInstance.destroy(); this.chartInstance = null; }
    this.chartInstance = new Chart(ctx, { type, data: { labels, datasets }, options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false }, scales, plugins } });
  }

  /** 월별 TWR 수익률 매트릭스 */
  static monthlyMatrix(res) {
    const twr = res.twrSeries, dates = this.currentDates;
    const years = {};
    let prevEnd = 1;
    for (let i = 0; i < dates.length; i++) {
      const last = i === dates.length - 1 || dates[i].substring(0, 7) !== dates[i + 1].substring(0, 7);
      if (!last) continue;
      const y = parseInt(dates[i].substring(0, 4), 10), m = parseInt(dates[i].substring(5, 7), 10);
      (years[y] = years[y] || {})[m] = prevEnd > 0 ? twr[i] / prevEnd - 1 : 0;
      prevEnd = twr[i];
    }
    return years;
  }

  static renderHeatmapView() {
    const sel = document.getElementById('heatmapTickerSelect');
    const vis = this.visibleResults() || {};
    const res = vis[sel?.value] || Object.values(vis)[0];
    const body = document.getElementById('heatmapTableBody');
    if (!res || !body) return;
    const M = this.monthlyMatrix(res);
    const years = Object.keys(M).map(Number).sort((a, b) => b - a);
    body.innerHTML = years.map(y => {
      let ytd = 1, any = false, cells = '';
      for (let m = 1; m <= 12; m++) {
        const r = M[y][m];
        if (r === undefined) { cells += '<td class="px-1 py-1.5 text-slate-700">-</td>'; continue; }
        any = true; ytd *= 1 + r;
        const p = r * 100;
        const cls = p >= 5 ? 'bg-emerald-600/80 text-emerald-100 font-bold' : p >= 2 ? 'bg-emerald-700/60 text-emerald-200' : p > 0 ? 'bg-emerald-900/40 text-emerald-300'
          : p <= -5 ? 'bg-rose-600/80 text-rose-100 font-bold' : p <= -2 ? 'bg-rose-800/60 text-rose-200' : p < 0 ? 'bg-rose-950/40 text-rose-300' : 'bg-slate-900 text-slate-400';
        cells += `<td class="px-1 py-1.5"><div class="heatmap-cell rounded-md px-1 py-1 ${cls}" title="${y}년 ${m}월: ${p >= 0 ? '+' : ''}${p.toFixed(2)}%">${p >= 0 ? '+' : ''}${p.toFixed(1)}%</div></td>`;
      }
      const yp = any ? (ytd - 1) * 100 : 0;
      return `<tr class="hover:bg-slate-800/30 border-b border-slate-800/40">
        <td class="px-2.5 py-2 font-bold text-slate-300 text-left sticky left-0 z-10 bg-slate-950 sticky-col-shadow">${y}</td>${cells}
        <td class="px-2 py-1.5"><div class="rounded-md px-1.5 py-1 font-bold border ${yp >= 0 ? 'bg-emerald-950/90 text-emerald-300 border-emerald-800/50' : 'bg-rose-950/90 text-rose-300 border-rose-800/50'}">${yp >= 0 ? '+' : ''}${yp.toFixed(1)}%</div></td></tr>`;
    }).join('') || '<tr><td colspan="14" class="px-3 py-6 text-slate-500 text-left"><div class="table-note">데이터가 없습니다.</div></td></tr>';
  }

  /** 성과표 점수 아래 'SPY 대비' 차이 */
  static vsBaselineTag(r) {
    if (r === this.baseline || (r.ticker === BacktestRunner.BASELINE && !r.isMix)) return this.baseline ? '<span class="block text-[9px] text-slate-400 mt-0.5">비교 기준</span>' : '';
    const c = QuantScoreEngine.compare(r, this.baseline);
    if (!c) return '';
    // 색은 95% 표본 오차를 넘는 차이에만 칠한다 (오차는 5축 점수 탭을 열 때 계산)
    const band = this.scoreBand(r), sv = this.scoreVerdict(r), v = sv && !sv.weak ? sv.verdict : null;
    return `<span class="block text-[9px] ${v === 'above' ? 'text-emerald-300' : v === 'below' ? 'text-rose-300' : 'text-slate-400'} mt-0.5" title="같은 기간·같은 입금의 SPY ${c.baseScore}점과의 차이${band ? ` · 95% 표본 오차 ±${band.toFixed(1)}점 → ${sv?.verdict === 'tie' ? '우열 구분 불가' : sv?.weak ? `오차는 넘지만 전략 ${sv.family}개를 함께 비교한 점을 보정하면 우연일 수 있는 차이` : '오차를 넘는 차이'}` : r.rankEligible === false ? ' · 상장 이전 추정치가 섞여 있어 오차 범위는 계산하지 않습니다' : this.runInputs?.uncertainty === undefined ? ' · 오차 범위는 5축 점수 탭을 열면 계산합니다' : ' · 오차 범위를 계산하지 못했습니다(검증 기간 3년 미만 등)'}">SPY 대비 ${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(1)}${band ? ` ±${this.bandText(band)}` : ''}</span>`;
  }

  /** SPY 와의 점수 차이의 95% 표본 오차(점). 아직 계산하지 않았거나 계산 대상이 아니면 null */
  static scoreBand(r) {
    return this.runInputs?.uncertainty?.byKey?.[r.ticker]?.band || null;
  }

  /** 함께 비교한 전략 수까지 보정한 판정 { verdict, weak, pAdj, family }. 필터로 숨긴 전략도 비교에 들어간 것으로 센다 */
  static scoreVerdict(r) {
    const ri = this.runInputs;
    if (!ri?.uncertainty || !this.baseline || !this.currentResults) return null;
    if (!ri.verdicts || ri.verdictsFor !== ri.uncertainty) {
      ri.verdictsFor = ri.uncertainty;
      ri.verdicts = QuantScoreEngine.gapVerdicts(Object.values(this.currentResults).map(x => ({ key: x.ticker, diff: QuantScoreEngine.compare(x, this.baseline)?.diff ?? NaN, band: this.scoreBand(x) })));
    }
    return ri.verdicts[r.ticker] || null;
  }

  static verdictLabel(v) {
    return !v ? '' : v.verdict === 'tie' ? '구분 불가' : v.weak ? '약한 차이' : v.verdict === 'above' ? '높음' : '낮음';
  }

  static bandText(b) {
    return b < 9.95 ? b.toFixed(1) : b.toFixed(0);
  }

  /** 성과표 점수 아래 하위점수 */
  static subScoreTag(r) {
    const s = r.scoreBreakdown?.sub;
    if (!s || s.earn === null || s.guard === null) return '';
    return `<span class="block text-[9px] text-slate-400 mt-0.5" title="총점 = (수익·효율 65% + 위험 방어 35%) × 표본 기간 보정">수익·효율 ${s.earn.toFixed(0)} · 위험 방어 ${s.guard.toFixed(0)}</span>`;
  }

  static AXIS_BEHIND = {
    return: '같은 입금으로 얻은 초과수익(XIRR − 무위험금리)이 작았거나, SPY를 꾸준히 앞서지 못했습니다(정보비율).',
    efficiency: '감수한 하락 위험에 비해 얻은 초과수익이 SPY보다 적었습니다.',
    pain: '낙폭이 SPY보다 깊거나 오래 이어졌습니다. 상관이 낮은 자산을 섞을 때 주로 달라지는 축입니다.',
    tail: '나쁜 날(하위 5%)의 하루 손실이 SPY보다 컸습니다.',
    path: '월수익을 무작위로 다시 뽑은 경로에서 하위 5% 결과나 원금손실 확률이 SPY보다 나빴습니다.'
  };

  /** 5축 해설: 총점 구간이 아니라 기준선과의 축별 차이로 강점·약점을 말한다 (방어형 전략에 '채권으로 보완' 같은 엉뚱한 조언 방지) */
  static scoreProfileText(res, cmp) {
    const esc = QuantUtils.escapeHTML;
    const range = `${this.currentDates[0] || ''} ~ ${this.currentDates[this.currentDates.length - 1] || ''}`;
    if (res.ticker === BacktestRunner.BASELINE && !res.isMix) return '이 전략이 <b>비교 기준</b>입니다. 종합점수의 절대 수준은 검증 기간에 크게 좌우되므로(같은 SPY도 2000~2010년 약 21점, 2016~2026년 약 71점), 다른 전략은 이 점수와의 차이로 읽으세요.';
    if (!cmp) return '비교 기준인 SPY 시세가 없어 축별 강약을 표시하지 못했습니다.';
    const p1 = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}점`;
    const ri = this.runInputs, band = this.scoreBand(res), sv = this.scoreVerdict(res), v = sv?.verdict || null;
    const base = `같은 기간·같은 입금의 SPY(${cmp.baseScore}점)`, size = `${Math.abs(cmp.diff).toFixed(1)}점`, up = cmp.diff > 0;
    let head;
    if (cmp.diff === 0) head = `${base}와 <b>같은 점수</b>입니다.`;
    else if (v === 'tie') head = `${base}보다 ${size} ${up ? '높지만' : '낮지만'} 95% 표본 오차(±${band.toFixed(1)}점) 안이라 <b>우열을 말할 수 없습니다</b>.`;
    else if (sv?.weak) head = `${base}보다 ${size} ${up ? '높습니다' : '낮습니다'}. 95% 표본 오차(±${band.toFixed(1)}점)는 넘지만, 전략 ${sv.family}개를 한꺼번에 비교한 점을 보정하면 <b>우연일 수 있는 차이</b>입니다.`;
    else if (v) head = `${base}보다 <b class="${up ? 'text-emerald-300' : 'text-rose-300'}">${size} ${up ? '높습니다' : '낮습니다'}</b>. 95% 표본 오차(±${band.toFixed(1)}점)를 넘는 차이입니다.`;
    else head = `${base}보다 ${size} ${up ? '높습니다' : '낮습니다'}. ${res.rankEligible === false ? '상장 이전 추정치가 섞여 있어 우열은 판정하지 않습니다.' : ri && ri.uncertainty === undefined ? '이 차이가 오차 범위를 넘는지 아래에서 계산하고 있습니다.' : '오차 범위를 계산하지 못했으므로 우열로 읽지 마세요.'}`;
    const parts = [];
    if (cmp.best && cmp.best.pts >= 0.5) parts.push(`가장 앞선 축은 <b>${esc(cmp.best.label)}</b>(${p1(cmp.best.pts)})입니다.`);
    if (cmp.worst && cmp.worst.pts <= -0.5) parts.push(`가장 뒤진 축은 <b>${esc(cmp.worst.label)}</b>(${p1(cmp.worst.pts)})입니다 — ${this.AXIS_BEHIND[cmp.worst.key]}`);
    if (!parts.length) parts.push('다섯 축 모두 SPY와 0.5점 안쪽으로 비슷합니다.');
    return `${head} ${parts.join(' ')} <span class="text-slate-500">(${esc(range)})</span>`;
  }

  /**
   * 점수의 안정성: 전반·후반을 각각 새로 투자한 점수와 순위. 점수 탭을 처음 열 때 한 번 계산해 실행 입력에 붙여 둔다.
   */
  static renderScoreStability() {
    const box = document.getElementById('scoreStabilityBox');
    if (!box) return;
    const ri = this.runInputs, esc = QuantUtils.escapeHTML;
    const vis = Object.values(this.visibleResults() || {}).filter(r => r.rankEligible !== false);
    const wrap = (body) => `<div class="bg-slate-950/80 p-4 rounded-xl border border-slate-800/80 text-xs text-slate-300 space-y-2"><div class="font-bold text-slate-100">🔁 점수의 안정성 — 전반·후반을 따로 투자했다면</div>${body}</div>`;
    if (!ri || !vis.length) { box.innerHTML = ''; return; }
    if (ri.half === undefined) {
      box.innerHTML = wrap('<div class="text-slate-400" id="scoreStabilityProgress">계산 중…</div>');
      if (ri.halfPending) return;
      ri.halfPending = true;
      const elig = new Set(Object.values(this.currentResults || {}).filter(r => r.rankEligible !== false).map(r => r.ticker));
      BacktestRunner.halfScores(ri.specs.filter(sp => elig.has(sp.key)), ri.ctx, ri.config, {
        isCancelled: () => this.runInputs !== ri,
        onProgress: (v) => { const p = document.getElementById('scoreStabilityProgress'); if (p && this.runInputs === ri) p.textContent = `계산 중… ${Math.round(v * 100)}%`; }
      }).then(h => { ri.half = h; }).catch(err => { console.error('Half-period scores failed:', err); ri.half = null; ri.halfError = true; }).finally(() => { ri.halfPending = false; if (this.runInputs === ri) { this.renderScoreStability(); this.renderScoreErrors(); } });
      return;
    }
    if (!ri.half) {
      box.innerHTML = wrap(`<div class="text-slate-400">${ri.halfError ? '전반·후반 점수를 계산하지 못했습니다.' : '검증 기간이 짧아(절반이 2년 미만) 전반·후반 점수를 따로 계산하지 않았습니다. 점수가 특정 시기의 결과일 수 있으니 기간을 늘려 비교하세요.'}</div>`);
      return;
    }
    const { ranges, scores } = ri.half;
    const rows = vis.filter(r => scores[r.ticker]).map(r => ({ r, full: r.score, h: scores[r.ticker] }));
    const rankOf = (get) => { const s = rows.map(get); return rows.map(x => 1 + s.filter(v => v > get(x)).length); };
    const rf = rankOf(x => x.full), r1 = rankOf(x => x.h[0]), r2 = rankOf(x => x.h[1]);
    const order = rows.map((x, i) => i).sort((a, b) => rf[a] - rf[b]);
    const cell = (v, rk) => `${v.toFixed(1)} <span class="block sm:inline text-slate-400">(${rk}위)</span>`;
    const n = rows.length, top = order[0];
    let note = '';
    if (n >= 2) {
      const rho = n >= 5 ? QuantUtils.spearman(rows.map(x => x.h[0]), rows.map(x => x.h[1])) : NaN;
      note = `전체 1위 <b>${esc(rows[top].r.ticker)}</b>는 전반 ${r1[top]}위, 후반 ${r2[top]}위였습니다.${isFinite(rho) ? ` 전반과 후반 순위의 상관은 ${rho >= 0 ? '+' : ''}${rho.toFixed(2)}입니다(1이면 순위가 그대로, 0이면 무관).` : ''}`;
    }
    const mo = (d) => d.slice(0, 7);
    box.innerHTML = wrap(`
      <div class="text-[11px] text-slate-400 font-num">전반 ${mo(ranges[0][0])}~${mo(ranges[0][1])} · 후반 ${mo(ranges[1][0])}~${mo(ranges[1][1])}</div>
      <div class="overflow-x-auto"><table class="w-full text-[11px] text-left">
        <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-1 sm:px-2 py-1.5">전략</th><th class="px-1 sm:px-2 py-1.5">전체 점수</th><th class="px-1 sm:px-2 py-1.5">전반</th><th class="px-1 sm:px-2 py-1.5">후반</th></tr></thead>
        <tbody class="divide-y divide-slate-800/60 font-num">${order.map(i => `<tr><td class="px-1 sm:px-2 py-1.5 font-bold max-w-[72px] sm:max-w-[200px] truncate ${rows[i].r.isMix ? 'text-amber-400' : 'text-slate-200'}" title="${esc(rows[i].r.ticker)}">${esc(rows[i].r.ticker)}</td><td class="px-1 sm:px-2 py-1.5 whitespace-nowrap">${cell(rows[i].full, rf[i])}</td><td class="px-1 sm:px-2 py-1.5 whitespace-nowrap">${cell(rows[i].h[0], r1[i])}</td><td class="px-1 sm:px-2 py-1.5 whitespace-nowrap">${cell(rows[i].h[1], r2[i])}</td></tr>`).join('')}</tbody>
      </table></div>
      ${note ? `<p class="leading-relaxed">${note}</p>` : ''}
      <p class="text-[10px] text-slate-500 leading-relaxed">전반·후반은 각각 처음부터 새로 투자한 결과이며, 기간이 짧아 생기는 감점(표본 보정)은 빼고 비교했습니다. 순위가 크게 뒤바뀌면 전체 기간 1위도 특정 시기의 덕일 수 있습니다. 참고로 이 앱의 전 종목을 5년씩 나눠 확인했을 때(2001~2025년 네 구간), 앞 5년과 다음 5년의 순위 상관은 총점 평균 +0.4(구간별 +0.1~+0.7), 수익·효율 +0.3(−0.1~+0.6), 위험 방어 +0.8(+0.6~+0.9)이었습니다. 위험 방어 성향은 대체로 이어지지만 높은 수익은 그렇지 않았습니다.</p>`);
  }

  /**
   * SPY 와의 점수 차이가 우연으로 볼 수 있는 범위인지: 점수 탭을 처음 열 때 한 번 계산(전·후반 점수 다음 차례)해 실행 입력에 붙여 둔다.
   */
  static renderScoreErrors() {
    const box = document.getElementById('scoreErrorBox');
    if (!box) return;
    const ri = this.runInputs, esc = QuantUtils.escapeHTML, B = BacktestRunner.BASELINE;
    const isB = (r) => r.ticker === B && !r.isMix;
    const vis = Object.values(this.visibleResults() || {}).filter(r => r.rankEligible !== false && r.scoreBreakdown?.sub).sort((a, b) => b.score - a.score);
    if (!ri || !this.baseline || !vis.some(r => !isB(r))) { box.innerHTML = ''; return; }
    if (ri.uncertainty === undefined && !ri.uncertaintyPending && ri.half !== undefined) {
      ri.uncertaintyPending = true;
      const elig = new Set(Object.values(this.currentResults || {}).filter(r => r.rankEligible !== false && !isB(r)).map(r => r.ticker));
      BacktestRunner.scoreUncertainty(ri.specs.filter(sp => elig.has(sp.key)), ri.ctx, ri.config, ri.periodMonths, {
        isCancelled: () => this.runInputs !== ri,
        onProgress: (v) => { const p = document.getElementById('scoreErrorProgress'); if (p && this.runInputs === ri) p.textContent = `오차 범위 계산 중… ${Math.round(v * 100)}%`; }
      }).then(u => { ri.uncertainty = u; }).catch(err => { console.error('Score uncertainty failed:', err); ri.uncertainty = null; ri.uncertaintyError = true; }).finally(() => {
        ri.uncertaintyPending = false;
        if (this.runInputs !== ri) return;
        this.renderSummaryTableBody(this.currentResults);
        this.renderScoreBreakdownView();
      });
    }
    const done = ri.uncertainty !== undefined, u = ri.uncertainty;
    const gapCell = (r) => {
      if (isB(r)) return '<span class="text-slate-400">비교 기준</span>';
      const c = QuantScoreEngine.compare(r, this.baseline), band = this.scoreBand(r), sv = this.scoreVerdict(r);
      const tag = sv ? [this.verdictLabel(sv), sv.verdict === 'tie' ? 'border-slate-600 text-slate-300' : sv.weak ? 'border-amber-700 text-amber-300' : sv.verdict === 'above' ? 'border-emerald-700 text-emerald-300' : 'border-rose-800 text-rose-300'] : null;
      return `${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(1)}${band ? ` <span class="text-slate-400">±${this.bandText(band)}</span>` : ''}${tag ? ` <span class="block w-fit sm:inline text-[10px] px-1 rounded border font-sans ${tag[1]}">${tag[0]}</span>` : ''}`;
    };
    const cls = 'px-1 sm:px-2 py-1.5';
    const status = !done ? '<div class="text-[11px] text-slate-400" id="scoreErrorProgress">오차 범위 계산 중…</div>'
      : !u ? `<div class="text-[11px] text-amber-200">${ri.uncertaintyError ? '오차 범위를 계산하지 못했습니다.' : '검증 기간이 3년 미만이라 오차 범위를 계산하지 않았습니다.'} 점수 차이를 우열로 읽지 마세요.</div>` : '';
    box.innerHTML = `<div class="bg-slate-950/80 p-4 rounded-xl border border-slate-800/80 text-xs text-slate-300 space-y-2">
      <div class="font-bold text-slate-100">📏 SPY와의 점수 차이 — 우연으로 볼 수 있는 범위인가</div>${status}
      <div class="overflow-x-auto"><table class="w-full text-[11px] text-left">
        <thead class="text-slate-400 border-b border-slate-800"><tr><th class="${cls}">전략</th><th class="${cls}">점수</th><th class="${cls}">SPY 대비 (±95% 오차)</th><th class="${cls} whitespace-nowrap">수익·<br class="sm:hidden">효율</th><th class="${cls} whitespace-nowrap">위험<br class="sm:hidden"> 방어</th></tr></thead>
        <tbody class="divide-y divide-slate-800/60 font-num">${vis.map(r => `<tr><td class="${cls} font-bold max-w-[64px] sm:max-w-[260px] truncate ${r.isMix ? 'text-amber-400' : 'text-slate-200'}" title="${esc(r.ticker)}">${esc(r.ticker)}</td><td class="${cls} whitespace-nowrap">${r.score.toFixed(1)}</td><td class="${cls} whitespace-nowrap">${gapCell(r)}</td><td class="${cls} whitespace-nowrap">${r.scoreBreakdown.sub.earn?.toFixed(0) ?? '-'}</td><td class="${cls} whitespace-nowrap">${r.scoreBreakdown.sub.guard?.toFixed(0) ?? '-'}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="text-[10px] text-slate-500 leading-relaxed">오차는 검증 기간의 거래일을 약 6개월 길이의 덩어리로 ${u ? `${u.reps}번 ` : ''}다시 뽑아 새로운 역사를 만들고, 같은 역사에서 이 전략과 SPY를 처음부터 다시 투자해 구한 95% 범위입니다. 차이가 오차보다 작으면 '구분 불가'이며 어느 쪽이 낫다고 말할 수 없습니다. 여러 전략을 함께 비교하면 실제 차이가 없어도 하나쯤은 우연히 오차를 넘기 쉽습니다(9개를 비교하면 약 30%). 그래서 비교한 전략 수까지 보정(Holm)해도 남는 차이만 '높음·낮음'으로, 보정하면 우연일 수 있는 차이는 '약한 차이'로 표시합니다. 참고로 이 앱의 전 종목을 5년씩 나눠 확인했을 때, SPY와 20점 미만이던 차이가 다음 5년에도 같은 방향이었던 비율은 59%에 그쳤고, 20~40점은 82%, 40점 이상은 93%였습니다.</p></div>`;
  }

  static renderScoreBreakdownView() {
    const sel = document.getElementById('scoreTickerSelect');
    const vis = this.visibleResults() || {};
    const res = vis[sel?.value] || Object.values(vis)[0];
    const grid = document.getElementById('scoreCardsGrid');
    const exp = document.getElementById('scoreExplanationBox');
    if (!grid || !exp) return;
    if (!res) {
      grid.innerHTML = '<div class="col-span-full text-xs text-slate-400 text-center py-6">표시할 100% 실데이터 전략이 없습니다. 필터를 해제하거나 시작 월을 조정하세요.</div>';
      exp.innerHTML = '';
      this.renderScoreStability();
      this.renderScoreErrors();
      return;
    }
    const esc = QuantUtils.escapeHTML;
    const mc = res.monteCarlo || {};
    const mcOn = !!(mc && mc.active !== false && mc.p50 > 0);
    const ffOn = !!(res.ff && res.ff.modelType && res.ff.modelType !== 'NONE');
    const metrics = {
      return: [['XIRR', `${res.annualizedXIRR.toFixed(1)}%`], ['FF 알파', ffOn ? `${res.ff.alpha >= 0 ? '+' : ''}${res.ff.alpha.toFixed(2)}%` : '-'], ['TWR CAGR', `${res.twrCagr.toFixed(1)}%`], ['정보비율', res.informationRatio.toFixed(2)]],
      efficiency: [['소티노', res.sortino.toFixed(2)], ['오메가', res.omega.toFixed(2)], ['페인 Ratio', res.painRatio.toFixed(2)]],
      pain: [['Ulcer', res.ulcerIndex.toFixed(1)], ['MDD', this.fmtMdd(res.twrMdd)], ['연 변동성', `${res.volAnn.toFixed(1)}%`]],
      tail: [['CVaR 95% (일)', `${res.cvar95 >= 0 ? '-' : '+'}${Math.abs(res.cvar95).toFixed(2)}%`]],
      path: [
        ['P5 / P50', mcOn ? `${QuantUtils.formatKRW(mc.p5)} / ${QuantUtils.formatKRW(mc.p50)}` : '-'],
        ['P5 연 XIRR', mcOn && isFinite(mc.p5Xirr) ? `${mc.p5Xirr >= 0 ? '+' : ''}${mc.p5Xirr.toFixed(1)}%` : '-'],
        ['원금손실 확률', mcOn && isFinite(mc.lossProb) ? `${mc.lossProb.toFixed(1)}%` : '-']
      ]
    };
    const colors = { return: 'purple', efficiency: 'amber', pain: 'rose', tail: 'cyan', path: 'emerald' };
    const bar = { purple: 'bg-purple-500', amber: 'bg-amber-500', rose: 'bg-rose-500', cyan: 'bg-cyan-500', emerald: 'bg-emerald-500' };
    const txt = { purple: 'text-purple-400', amber: 'text-amber-400', rose: 'text-rose-400', cyan: 'text-cyan-400', emerald: 'text-emerald-400' };
    const bd = res.scoreBreakdown;
    const totalW = bd.axes.filter(a => a.on).reduce((s, a) => s + a.weight, 0) || 1;
    const cmp = QuantScoreEngine.compare(res, this.baseline);
    const isBase = res.ticker === BacktestRunner.BASELINE && !res.isMix;
    grid.innerHTML = bd.axes.map((a, ai) => {
      const c = colors[a.key];
      const cx = cmp && !isBase && cmp.axes[ai].on ? cmp.axes[ai] : null;
      const gap = cx ? Math.round(cx.gap) : 0;
      const pill = !a.on ? '<span class="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-slate-700 font-bold text-slate-400">미적용</span>'
        : isBase ? '<span class="shrink-0 text-[10px] px-2 py-0.5 rounded-full border border-slate-700 font-bold text-slate-300">비교 기준</span>'
        : cx ? `<span class="shrink-0 text-[10px] px-2 py-0.5 rounded-full border font-bold font-num whitespace-nowrap ${gap >= 3 ? 'border-emerald-700 text-emerald-300' : gap <= -3 ? 'border-rose-800 text-rose-300' : 'border-slate-700 text-slate-300'}" title="축 달성률의 차이(%p)">SPY ${gap >= 0 ? '+' : ''}${gap}%p</span>` : '';
      const mark = cx ? `<div class="absolute inset-y-0 w-0.5 bg-slate-100" style="left:${Math.max(0, Math.min(99, cx.baseRatio * 100)).toFixed(0)}%" title="SPY"></div>` : '';
      const wLabel = !a.on ? '미적용' : (totalW < 0.999 ? `유효 ${Math.round((a.weight / totalW) * 100)}%` : `가중 ${Math.round(a.weight * 100)}%`);
      return `<div class="bg-slate-950/90 p-4 rounded-xl border border-slate-800/90 flex flex-col justify-between space-y-3">
        <div>
          <div class="text-[9px] text-slate-500 mb-0.5">${esc(Object.values(QuantScoreEngine.GROUPS).find(g => g.axes.includes(a.key))?.label || '')}</div>
          <div class="flex justify-between items-start gap-2 mb-2"><span class="font-bold text-xs min-w-0 ${txt[c]}">${esc(a.label)}</span>${pill}</div>
          <div class="space-y-1.5 text-[11px] text-slate-300">${metrics[a.key].map(([k, v]) => `<div class="flex justify-between gap-2"><span>${esc(k)}</span><span class="font-bold font-num text-right">${esc(v)}</span></div>`).join('')}</div>
        </div>
        <div>
          <div class="relative w-full bg-slate-900 rounded-full h-2 overflow-hidden border border-slate-800"><div class="${bar[c]} h-2 rounded-full" style="width:${(a.ratio * 100).toFixed(0)}%"></div>${mark}</div>
          <div class="text-[10px] text-slate-400 flex justify-between mt-1 font-num"><span>원점수 ${a.raw.toFixed(1)} / ${a.max}</span><span>기여 ${a.contribution.toFixed(1)}점 (${wLabel})</span></div>
        </div></div>`;
    }).join('');
    const s = res.score;
    const rawS = bd.rawTotal ?? s;
    const shortNote = bd.fSample < 0.7 ? ` <span class="text-amber-300">(단기 보정 전 ${rawS}점)</span>` : '';
    const sub = bd.sub || {}, subB = !isBase ? this.baseline?.scoreBreakdown?.sub : null;
    const subBar = (key, color) => {
      const v = sub[key], b = subB?.[key];
      if (v === null || v === undefined) return '';
      return `<div class="space-y-1"><div class="flex justify-between gap-2 text-[11px]"><span class="font-bold text-slate-200">${esc(QuantScoreEngine.GROUPS[key].label)}</span><span class="font-num font-bold">${v.toFixed(0)}<span class="text-slate-400 font-normal"> / 100${b !== null && b !== undefined ? ` · SPY ${b.toFixed(0)}` : ''}</span></span></div>
        <div class="relative w-full bg-slate-900 rounded-full h-2 overflow-hidden border border-slate-800"><div class="${color} h-2 rounded-full" style="width:${Math.max(0, Math.min(100, v)).toFixed(0)}%"></div>${b !== null && b !== undefined ? `<div class="absolute inset-y-0 w-0.5 bg-slate-100" style="left:${Math.max(0, Math.min(99, b)).toFixed(0)}%" title="SPY"></div>` : ''}</div></div>`;
    };
    exp.innerHTML = `
      <div class="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-800">
        <span class="font-bold text-sm text-slate-100">🏆 <span class="text-amber-400">${esc(res.ticker)}</span> 종합 점수 <span class="text-amber-300 font-num">${s}점</span> / 100${shortNote}</span>
        <span class="text-[11px] text-slate-400">표본 기간 보정계수 ${bd.fSample.toFixed(3)} (짧은 기간 감점)</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${subBar('earn', 'bg-purple-500')}${subBar('guard', 'bg-cyan-500')}</div>
      <p class="text-slate-300 leading-relaxed text-xs">${this.scoreProfileText(res, cmp)}</p>
      ${cmp && !isBase ? '<p class="text-[10px] text-slate-500">막대 위 흰 선은 같은 기간 SPY의 위치입니다. 축마다 실제로 도달하는 범위가 다르므로 축끼리 막대 길이를 비교하지 말고 흰 선과 비교하세요.</p>' : ''}${this.synthScoreNote(res)}`;
    this.renderScoreStability();
    this.renderScoreErrors();
  }

  /** 종합점수 해설 아래 합성(백필) 데이터 안내 — 순위 분리 여부와 실데이터 비교용 시작 월 제시 */
  static synthScoreNote(res) {
    const synth = res.synthRatio || 0, model = res.factorSynthRatio || 0;
    if (synth <= 0.05 && res.rankEligible !== false) return '';
    const esc = QuantUtils.escapeHTML;
    if (res.rankEligible === false) {
      const desc = this.modelSynthDesc(res);
      const sug = this.modelFreeStart(res);
      return `<p class="text-[11px] bg-rose-950/40 border border-rose-800/60 text-rose-200 rounded-lg px-3 py-2 leading-relaxed">🧪 <b>모델 추정 백필 비중 ${(model * 100).toFixed(0)}%</b>${desc ? ` (${esc(desc)})` : ''} · 전체 합성 ${(synth * 100).toFixed(0)}% — 이 점수의 상당 부분이 상장 이전 추정치에서 나왔으므로 <b>실데이터 전략과 같은 줄에서 순위를 매기지 않았습니다</b>(기준: 모델 추정 ${Math.round(GLOBAL_QUANT_CONFIG.MODEL_SYNTH_RANK_MAX * 100)}% 미만).${sug ? ` 실데이터로 비교하려면 시작 월을 <b>${esc(sug)}</b> 이후로 설정하세요.` : ''}</p>`;
    }
    return `<p class="text-[11px] bg-amber-950/40 border border-amber-800/60 text-amber-200 rounded-lg px-3 py-2 leading-relaxed">🧪 <b>합성(백필) 데이터 비중 ${(synth * 100).toFixed(0)}%</b>${model > 0.005 ? ` (모델 추정 ${(model * 100).toFixed(1)}%)` : ''} — 대부분 같은 지수를 추종하는 기존 ETF의 실제 데이터에 보수 차이만 반영해 이은 구간이라 순위 비교에 포함했습니다.</p>`;
  }

  /* ------------------------------------------------------------ CSV */
  static downloadCSV(rows, filename) {
    const csv = '\uFEFF' + rows.map(r => r.map(QuantUtils.csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  static exportResultsToCSV() {
    if (!this.currentResults) { ToastNotifier.show('내보낼 결과가 없습니다.', 'warning'); return; }
    const head = ['종목/전략', '구분', '구성', '리밸런싱', '종합점수', '합성비중(%)', '모델추정비중(%)', '순위대상', '투자원금', '최종평가금', '세금+비용(원)', '누적수익률(%)', 'XIRR(%)', 'TWR_CAGR(%)', '샤프', '소티노', '트레이너', '오메가', '페인', '추종오차(%)', '정보비율', 'Ulcer', 'CVaR95(%)', 'MDD(%)', 'FF알파(%)', 'MKT베타', 'MOM베타', 'R2', 'MC_P5', 'MC_P50', 'MC_P95', 'MC_손실확률(%)', 'MC_실제백분위(%)', 'MC_P5_XIRR(%)', 'SPY대비점수', 'SPY대비오차(95%)', '수익효율점수', '위험방어점수', 'SPY대비판정'];
    const vis = this.visibleResults() || {};
    if (!Object.keys(vis).length) { ToastNotifier.show('필터 조건에 맞는 결과가 없습니다.', 'warning'); return; }
    const rows = [head].concat(Object.values(vis).map(r => {
      const ffNone = !r.ff || r.ff.modelType === 'NONE';
      const ffProxy = r.ff?.modelType === 'PROXY';
      const mcOn = !!(r.monteCarlo && r.monteCarlo.active !== false && r.monteCarlo.p50 > 0);
      return [
        r.ticker, r.isMix ? '믹스' : '개별', Object.entries(r.allocations).map(([t, w]) => `${t}:${w}`).join(' '), r.rebalanceFreq, r.score, ((r.synthRatio || 0) * 100).toFixed(1),
        ((r.factorSynthRatio || 0) * 100).toFixed(1), r.rankEligible === false ? 'N(모델 추정 포함)' : 'Y',
        Math.round(r.investedKrw), Math.round(r.finalVal), Math.round(r.taxesPaid + r.divTaxKrw + r.feesPaid),
        r.cumulativeReturn.toFixed(2), r.annualizedXIRR.toFixed(2), r.twrCagr.toFixed(2), r.sharpe.toFixed(3), r.sortino.toFixed(3),
        (r.treynor === null || r.treynor === undefined) ? '' : r.treynor.toFixed(2), r.omega.toFixed(3), r.painRatio.toFixed(3), r.trackingError.toFixed(2), r.informationRatio.toFixed(3),
        r.ulcerIndex.toFixed(2), r.cvar95.toFixed(3), r.twrMdd.toFixed(2),
        ffNone ? '' : r.ff.alpha.toFixed(2),
        ffNone ? '' : r.ff.bMkt.toFixed(3),
        (ffNone || ffProxy) ? '' : r.ff.bMom.toFixed(3),
        ffNone ? '' : r.ff.rSquared.toFixed(3),
        mcOn ? Math.round(r.monteCarlo.p5) : '',
        mcOn ? Math.round(r.monteCarlo.p50) : '',
        mcOn ? Math.round(r.monteCarlo.p95) : '',
        mcOn ? (r.monteCarlo.lossProb ?? 0).toFixed(2) : '',
        mcOn ? (r.monteCarlo.actualPercentile ?? 50).toFixed(1) : '',
        mcOn ? (r.monteCarlo.p5Xirr ?? 0).toFixed(2) : '',
        QuantScoreEngine.compare(r, this.baseline)?.diff.toFixed(1) ?? '',
        this.scoreBand(r)?.toFixed(1) ?? '',
        r.scoreBreakdown?.sub?.earn?.toFixed(1) ?? '',
        r.scoreBreakdown?.sub?.guard?.toFixed(1) ?? '',
        this.verdictLabel(this.scoreVerdict(r))
      ];
    }));
    this.downloadCSV(rows, `etf_backtest_${this.currentDates[0]}_${this.currentDates[this.currentDates.length - 1]}.csv`);
    // 오차·판정은 5축 점수 탭을 처음 열 때 계산하므로, 그 전에 저장하면 두 칸이 비어 있는 이유를 알린다
    const noBand = this.baseline && this.runInputs && this.runInputs.uncertainty === undefined ? "\n'SPY대비오차'·'SPY대비판정' 칸은 5축 점수 탭에서 계산이 끝난 뒤 저장하면 채워집니다." : '';
    ToastNotifier.show((this.hideSynthetic ? '📥 성과표 CSV를 저장했습니다 (실데이터만 보기 필터 적용).' : '📥 성과표 CSV를 저장했습니다.') + noBand, 'success');
  }

  static exportHeatmapToCSV() {
    const sel = document.getElementById('heatmapTickerSelect');
    const vis = this.visibleResults() || {};
    const res = vis[sel?.value] || Object.values(vis)[0];
    if (!res) { ToastNotifier.show('내보낼 히트맵 데이터가 없습니다.', 'warning'); return; }
    const M = this.monthlyMatrix(res);
    const rows = [['연도', ...Array.from({ length: 12 }, (_, i) => `${i + 1}월(%)`), 'YTD(%)']];
    Object.keys(M).map(Number).sort((a, b) => b - a).forEach(y => {
      let ytd = 1;
      const cols = [];
      for (let m = 1; m <= 12; m++) { const r = M[y][m]; if (r === undefined) cols.push(''); else { ytd *= 1 + r; cols.push((r * 100).toFixed(2)); } }
      rows.push([y, ...cols, ((ytd - 1) * 100).toFixed(2)]);
    });
    this.downloadCSV(rows, `etf_monthly_twr_${res.ticker.replace(/[^A-Za-z0-9가-힣_-]/g, '_')}.csv`);
    ToastNotifier.show('📥 월별 수익률 CSV를 저장했습니다.', 'success');
  }

  /* ------------------------------------------------------------ S&P500+나스닥 시장 상태 점수 */
  static toggleTimingPanel() {
    const body = document.getElementById('timingPanelContent');
    const icon = document.getElementById('timingToggleIcon');
    if (!body) return;
    body.classList.toggle('hidden');
    const open = !body.classList.contains('hidden');
    if (icon) icon.textContent = open ? '▲ 접기' : '▼ 펼치기';
    if (open && this.timingTab === 'chart' && this.timingData?.available) this.renderTimingChart();
  }

  /**
   * live=true  : 🔄 버튼 — 세션·IndexedDB 시세 캐시를 건너뛰고 최근 구간과 보조 VIX/VXN 을 다시 받음
   * live='auto': 페이지 로드 직후 기준일이 최근 마감보다 늦을 때 — 캐시를 쓰는 일반 보충으로 ^GSPC/^NDX 최근 시세만 조용히 받음
   * live=false : 오프라인 DB + 이미 받아 둔 보충분만 사용
   */
  static async refreshMarketTiming(live = false) {
    const auto = live === 'auto';
    if (auto) live = false;
    const token = ++this.timingToken;
    const btn = document.getElementById('timingRefreshBtn');
    if (btn) btn.disabled = true;
    try {
      const data = auto
        ? await MarketTimingEngine.analyze({ offlineOnly: false, forceRefresh: false, fetchVol: false })
        : await MarketTimingEngine.analyze({ offlineOnly: !live, forceRefresh: live });
      if (token !== this.timingToken) return;
      // 자동 보충이 실패해 기준일이 그대로면 이미 그려 둔 화면을 유지(지연 경고는 그대로 표시됨)
      if (auto && (!data?.available || (this.timingData?.available && data.asOf <= this.timingData.asOf))) return;
      this.timingData = data;
      this.renderMarketTiming();
      if (live) {
        if (data?.available) {
          const vLabel = (data.vix.source === 'live' && data.vxn.source === 'live')
            ? '실시간 VIX·VXN 반영 완료'
            : (data.vix.source === 'live' ? 'VIX 실측 반영 · VXN 근사치 사용'
              : (data.vxn.source === 'live' ? 'VXN 실측 반영 · VIX 근사치 사용' : '실시간 VIX/VXN 미수신 — EWMA 변동성 근사치 사용'));
          if (data.tailFailed) {
            ToastNotifier.show(`⚠️ 최근 ^GSPC/^NDX 시세 수신 실패 — 오프라인 DB(${data.asOf}) 기준으로 표시합니다: ${data.current.tier.label} (${data.current.score}점)\n${vLabel}`, 'warning');
          } else if (data.refreshFailed) {
            ToastNotifier.show(`⚠️ 다시 받기 실패 — 이전에 받아 둔 시세(${data.asOf})로 표시합니다: ${data.current.tier.label} (${data.current.score}점)\n${vLabel}`, 'warning');
          } else {
            ToastNotifier.show(`🧭 시장 상태 재분석 완료 (${data.asOf}): ${data.current.tier.label} (${data.current.score}점)\n${vLabel}`, 'success');
          }
        } else {
          ToastNotifier.show(`⚠️ 시장 상태 분석 실패: ${data?.error || '데이터 부족'}`, 'warning');
        }
      }
    } catch (err) {
      if (token !== this.timingToken) return;
      if (auto && this.timingData?.available) return;
      this.timingData = { available: false, error: err?.message || String(err) };
      this.renderMarketTiming();
      if (live) ToastNotifier.show(`⚠️ 시장 상태 분석 오류: ${err?.message || err}`, 'error');
    } finally {
      if (token === this.timingToken && btn) btn.disabled = false;
    }
  }

  static switchTimingTab(tab) {
    this.timingTab = tab;
    const map = { indicators: 'btnTimingIndicators', history: 'btnTimingHistory', chart: 'btnTimingChart' };
    Object.entries(map).forEach(([k, id]) => {
      const b = document.getElementById(id);
      if (b) b.className = `px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition ${k === tab ? 'bg-cyan-500 text-slate-950 shadow' : 'bg-slate-800/90 text-slate-400 hover:text-slate-200'}`;
    });
    document.getElementById('timingIndicatorsPane')?.classList.toggle('hidden', tab !== 'indicators');
    document.getElementById('timingHistoryPane')?.classList.toggle('hidden', tab !== 'history');
    document.getElementById('timingChartPane')?.classList.toggle('hidden', tab !== 'chart');
    const descs = {
      indicators: 'S&P 500과 나스닥 100 주요 지표를 통합 비교합니다.',
      history: `${this.timingData?.spanLabel || '장기'} 사후(표본 내) 검증(배당 포함 총수익)입니다. 통계적 판정은 252거래일 격자(시작 위상 252개 평균)와 1년 창 겹침 보정(HAC)·다중검정 보정(Holm) 기준입니다.`,
      chart: '시장 상태 점수(좌축)와 양대 지수 통합 경로(우축 로그)를 겹쳐 봅니다.'
    };
    const dEl = document.getElementById('timingTabDesc');
    if (dEl) dEl.textContent = descs[tab] || '';
    if (tab === 'chart' && this.timingData?.available) this.renderTimingChart();
  }

  static setTimingChartRange(range) {
    this.timingChartRange = range;
    document.querySelectorAll('[data-timing-range]').forEach(b => {
      const act = b.dataset.timingRange === range;
      b.className = act
        ? 'px-2.5 py-1 rounded text-[11px] font-bold bg-cyan-500 text-slate-950 border border-cyan-400'
        : 'px-2.5 py-1 rounded text-[11px] font-bold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700';
    });
    if (this.timingData?.available) this.renderTimingChart();
  }

  static renderMarketTiming() {
    const d = this.timingData;
    const esc = QuantUtils.escapeHTML;
    const badge = document.getElementById('timingHeaderBadge');
    const vBox = document.getElementById('timingVerdictBox');
    const pGrid = document.getElementById('timingPillarsGrid');
    const iBody = document.getElementById('timingIndicatorBody');
    const bBody = document.getElementById('timingBacktestBody');
    const wBox = document.getElementById('timingWaitBox');
    const lBox = document.getElementById('timingLandmarksBox');
    const eBox = document.getElementById('timingEvidenceBox');

    if (!d || !d.available) {
      if (eBox) eBox.innerHTML = '';
      if (this.timingChartInstance) { this.timingChartInstance.destroy(); this.timingChartInstance = null; }
      if (badge) { badge.textContent = '분석 불가'; badge.className = 'text-[10px] px-2 py-0.5 rounded border border-rose-800 bg-rose-950 text-rose-300 font-bold'; }
      if (vBox) vBox.innerHTML = `<span class="text-rose-400">⚠️ ${esc(d?.error || 'S&P 500·나스닥 100 데이터를 불러올 수 없습니다.')}</span>`;
      if (pGrid) pGrid.innerHTML = '';
      if (iBody) iBody.innerHTML = '';
      if (bBody) bBody.innerHTML = '';
      if (wBox) wBox.innerHTML = '';
      if (lBox) lBox.innerHTML = '';
      ['timingSplitBox', 'timingKrwBox', 'timingCauseBox', 'timingDcaBox', 'timingRiskBox'].forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = ''; });
      return;
    }

    const tone = {
      emerald: { pill: 'bg-emerald-950 text-emerald-300 border-emerald-700', box: 'bg-emerald-950/30 border-emerald-700/60', text: 'text-emerald-300', bar: 'bg-emerald-500' },
      cyan:    { pill: 'bg-cyan-950 text-cyan-300 border-cyan-700',          box: 'bg-cyan-950/30 border-cyan-700/60',       text: 'text-cyan-300',    bar: 'bg-cyan-500' },
      slate:   { pill: 'bg-slate-800 text-slate-200 border-slate-600',       box: 'bg-slate-950/80 border-slate-700/80',     text: 'text-slate-200',   bar: 'bg-slate-400' },
      amber:   { pill: 'bg-amber-950 text-amber-300 border-amber-700',       box: 'bg-amber-950/30 border-amber-700/60',     text: 'text-amber-300',   bar: 'bg-amber-500' },
      rose:    { pill: 'bg-rose-950 text-rose-300 border-rose-700',          box: 'bg-rose-950/30 border-rose-700/60',       text: 'text-rose-300',    bar: 'bg-rose-500' }
    };
    const cur = d.current;
    const t = tone[cur.tier.tone] || tone.slate;
    const ev = d.evidence || null;
    const evSupported = !!ev?.supported;
    const rk = d.risk || null, rl = rk?.levels?.[rk.current.level] || null;
    if (badge) {
      badge.textContent = `${cur.tier.badge} · ${cur.score.toFixed(1)}점${rl ? ` · 3개월 하락 위험 ${rl.label}` : ''}${ev && !evSupported ? ' · 수익 예측력 미확인' : ''}`;
      badge.className = `text-[10px] px-2 py-0.5 rounded border font-bold ${t.pill}`;
    }
    const histBtn = document.getElementById('btnTimingHistory');
    if (histBtn && d.spanYears) histBtn.textContent = `📜 ${d.spanYears}년 사후(표본 내) 검증`;

    const curStat = d.tierStats.find(x => x.key === cur.tier.key);
    const sampleSpan = (d.sampleStart && d.sampleEnd) ? `${d.sampleStart.slice(0, 4)}~${d.sampleEnd.slice(0, 4)}` : '과거';
    const statParts = [];
    if (curStat && curStat.avg1y !== null) {
      statParts.push(`향후 1년(총수익) 평균 <b class="${curStat.avg1y >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${curStat.avg1y >= 0 ? '+' : ''}${curStat.avg1y.toFixed(1)}%</b>`);
      if (curStat.win1y !== null) statParts.push(`승률 <b>${curStat.win1y.toFixed(0)}%</b>`);
      if (curStat.avg2yAnn !== null) statParts.push(`2년 연평균 <b>${curStat.avg2yAnn >= 0 ? '+' : ''}${curStat.avg2yAnn.toFixed(1)}%</b>`);
    }
    const statLine = statParts.length
      ? `유사 구간(${esc(sampleSpan)}, ${curStat.episodes ?? 0}회 · ${curStat.count.toLocaleString()}거래일, 1년 창 중첩) ${statParts.join(' · ')}`
      : '';
    const sgn = (v, dec = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(dec)}`;
    const evTone = (lv) => lv === 'significant' ? tone.emerald : (lv === 'reversed' || lv === 'contradicted') ? tone.rose : lv === 'weak' ? tone.amber : tone.slate;
    let evLine = '', evWarn = '';
    if (curStat && curStat.evidence) {
      const lv = curStat.evidence.level;
      const pill = `<span class="inline-block text-[10px] px-1.5 py-0.5 rounded border font-bold ${evTone(lv).pill}">겹침 보정 판정: ${esc(curStat.evidence.label)}</span>`;
      const ciTxt = curStat.nonOverlapCI ? `, 95% 구간 ${sgn(curStat.nonOverlapCI[0])}~${sgn(curStat.nonOverlapCI[1])}%` : '';
      const vr = curStat.vsRest;
      const adjTxt = vr && vr.pAdj !== undefined ? ` · ${vr.family}개 등급 동시 검정 보정 ${vr.pAdj.toFixed(2)}` : '';
      const restTxt = vr && curStat.rest1y !== null ? ` · 나머지 기간 ${sgn(curStat.rest1y)}% 대비 <b>${sgn(vr.diff)}%p</b> (p=${vr.p.toFixed(2)}${adjTxt})` : '';
      evLine = curStat.nonOverlap1y !== null
        ? `252거래일 격자 표본: 이 등급 1년 평균 <b>${sgn(curStat.nonOverlap1y)}%</b> (독립 환산 n≈${curStat.nonOverlapN}${ciTxt})${restTxt} ${pill}`
        : pill;
      if (lv !== 'significant' && lv !== 'baseline') {
        const icTxt = ev?.ic ? ` 점수 전체로 봐도 점수–향후 1년 수익 순위상관은 ρ=${sgn(ev.ic.rho, 2)} (95% 구간 ${sgn(ev.ic.lo, 2)}~${sgn(ev.ic.hi, 2)})${evSupported ? '입니다.' : '로 통계적으로 확인되지 않습니다.'}` : '';
        evWarn = `⚠️${icTxt} 위 '유사 구간' 평균은 하루하루의 1년 창이 서로 겹쳐 실제보다 정밀해 보이므로 투입 판단의 근거로 쓰기 어렵습니다.`;
      }
    }
    const vixTag = d.vix.source === 'live' ? `실측 ${d.vix.date}` : 'EWMA21 근사';
    const vxnTag = d.vxn.source === 'live' ? `실측 ${d.vxn.date}` : 'EWMA21 근사';
    const fmtD = (v) => (v === null || v === undefined) ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
    const tr = cur.trend || { label: '점수 보합', tone: 'slate' };
    const trPill = (cur.delta5d !== null && cur.delta5d !== undefined)
      ? `<span class="text-[10px] px-2 py-0.5 rounded border font-num font-bold ${(tone[tr.tone] || tone.slate).pill}">점수 변화 5일 ${fmtD(cur.delta5d)} · 20일 ${fmtD(cur.delta20d)}${cur.idx5d !== null && cur.idx5d !== undefined ? ` · 지수 5일 ${fmtD(cur.idx5d)}%` : ''} · ${esc(tr.label)}</span>`
      : '';
    // 데이터 지연: 기준일 이후 마감된 미국 거래일이 있으면 경고
    const stalePill = d.staleTradingDays > 0
      ? `<span class="text-[10px] px-2 py-0.5 rounded border font-bold ${tone.amber.pill}">⚠️ 최근 ${d.staleTradingDays}거래일 미반영 (최근 마감 ${esc(d.latestClosed || '')}) · 🔄 버튼으로 갱신</span>`
      : '';
    // 등급 안정성: 최근 20거래일 중 같은 등급 일수 + 가까운 경계까지 거리
    const stb = cur.stability;
    const stabPill = stb
      ? `<span class="text-[10px] px-2 py-0.5 rounded border font-num leading-relaxed ${stb.nearBoundary ? tone.amber.pill : 'bg-slate-900/70 text-slate-400 border-slate-800'}">최근 ${stb.windowDays}거래일 중 ${stb.sameTierDays}일 같은 등급${stb.toLower !== null ? ` · ${stb.lowerBound}점 밑이면 등급 변경(${stb.toLower.toFixed(1)}점 여유)` : ''}${stb.toUpper !== null ? ` · ${stb.upperBound}점 이상이면 등급 변경(${stb.toUpper.toFixed(1)}점 남음)` : ''}${stb.heldFrom ? ` · 점수는 옆 등급 구간에 들어섰지만 경계 완충(±${stb.buffer}점) 안이라 등급 유지 중` : ''}${stb.nearBoundary ? ' · 경계 근처라 등급이 쉽게 바뀔 수 있음' : ''}</span>`
      : '';
    // 3개월 하락 위험 눈금: 점수가 아니라 현재 변동성 수준(그날까지의 과거 대비 5단계)으로 판정
    let riskBlock = '';
    if (rl) {
      const rt = tone[rl.tone] || tone.slate, pc = rk.current.pct;
      const rankTxt = pc >= 50 ? `상위 ${Math.max(1, Math.round(100 - pc))}%` : `하위 ${Math.max(1, Math.round(pc))}%`;
      const ret = rk.ic?.ret;
      riskBlock = `<div class="rounded-lg border px-2.5 py-2 space-y-1.5 ${rt.box}">
              <div class="flex items-center gap-2 flex-wrap"><span class="text-[11px] font-bold text-slate-100">📉 앞으로 3개월 하락 위험</span><span class="text-[11px] px-2 py-0.5 rounded border font-bold ${rt.pill}">${esc(rl.label)}</span></div>
              <div class="flex gap-1" role="img" aria-label="하락 위험 5단계 중 ${rk.current.level + 1}단계">${rk.levels.map((x, k) => `<div class="h-1.5 flex-1 rounded-full ${k <= rk.current.level ? rt.bar : 'bg-slate-800'}"></div>`).join('')}</div>
              <p class="text-[11px] text-slate-300 leading-relaxed">지금 변동성은 연 ${rk.current.vol.toFixed(1)}%로 과거의 ${rankTxt} 수준입니다. 과거 같은 단계에서 투입한 뒤 3개월 안에 진입가보다 ${Math.abs(rk.dropThreshold)}% 이상 내려간 적이 있는 비율은 <b class="font-num">${rl.dropPct.toFixed(0)}%</b>${rl.ci ? ` <span class="text-slate-400">(95% 구간 ${rl.ci[0].toFixed(0)}~${rl.ci[1].toFixed(0)}%)</span>` : ''}였고, 전체 평균은 ${rk.all.dropPct.toFixed(0)}%입니다. 하락 위험의 눈금일 뿐 수익 예측은 아닙니다${ret && ret.lo <= 0 && ret.hi >= 0 ? '(변동성과 이후 3개월 수익의 관계는 확인되지 않았습니다)' : ''}.</p>
            </div>`;
    }
    // 47점 미만일 때: 같은 점수대에 섞인 과열형·약세형 중 지금과 같은 원인만 따로
    const causes = d.causeStats || [];
    const cNow = causes.find(c => c.key === cur.cause) || null;
    const ciPct = (ci) => (ci ? `95% 구간 ${sgn(ci[0], 0)}~${sgn(ci[1], 0)}%` : '구간 계산 불가');
    let causeLine = '';
    if (cNow && cNow.mean1y !== null) {
      const cOth = causes.find(c => c.key !== cur.cause);
      causeLine = `🔀 47점 미만에는 원인이 정반대인 두 상황이 섞여 있습니다. 지금은 <b>${esc(cNow.label)}</b>(${esc(cNow.desc)})입니다. ${esc(cNow.label)}만 보면 이후 1년 평균 <b class="font-num">${sgn(cNow.mean1y)}%</b> <span class="text-slate-400">(독립 환산 n≈${cNow.nEff}, ${ciPct(cNow.ci)})</span>${cOth && cOth.mean1y !== null ? `, ${esc(cOth.label)}은 <b class="font-num">${sgn(cOth.mean1y)}%</b>` : ''}였습니다 · 판정 ${esc(cNow.evidence?.label || '-')}`;
    }
    // 목돈 투입 방식: 현재 국면에서 3·6개월 분할 vs 일시 투입 (첫 투입 1년 뒤, 겹침 보정 95% 구간)
    const splitVerdict = (st) => (!st || st.lo === null || st.hi === null) ? '판정 불가' : st.hi < 0 ? '일시 투입 우위' : st.lo > 0 ? '분할 우위' : '구분 불가';
    const splitTone = (st) => { const v = splitVerdict(st); return v === '일시 투입 우위' ? tone.amber.pill : v === '분할 우위' ? tone.emerald.pill : tone.slate.pill; };
    const splitTxt = (st) => `<b class="font-num">${sgn(st.mean, 2)}%p</b> <span class="text-slate-400">(95% 구간 ${st.lo !== null ? sgn(st.lo, 2) : '-'}~${st.hi !== null ? sgn(st.hi, 2) : '-'} · 분할이 나았던 날 ${st.winPct.toFixed(0)}%)</span> <span class="inline-block text-[10px] px-1.5 rounded border font-bold ${splitTone(st)}">${splitVerdict(st)}</span>`;
    const splitPlans = d.splitAnalysis?.plans || [];
    const curSplits = splitPlans.map(p => ({ months: p.months, st: p.byTier?.[cur.tier.key] || null })).filter(x => x.st);
    let splitLine = '';
    if (curSplits.length) {
      const names = (v) => curSplits.filter(x => splitVerdict(x.st) === v).map(x => `${x.months}개월`).join('·');
      const lumpWin = names('일시 투입 우위'), splitWin = names('분할 우위'), tie = names('구분 불가');
      // 절 끝맺음: 마지막 절만 '~습니다', 앞 절은 '~고'
      const parts = [];
      if (splitWin) parts.push([`${splitWin} 분할은 일시 투입보다 유의하게 나았`, '고', '습니다']);
      if (lumpWin) parts.push([`${lumpWin} 분할은 일시 투입보다 유의하게 낮았`, '고', '습니다']);
      if (tie) parts.push([`${tie} 분할은 일시 투입과의 차이가 0과 통계적으로 구분되지 않았`, '고', '습니다']);
      const concl = parts.length
        ? `이 국면에서 ${parts.map((p, k) => p[0] + (k === parts.length - 1 ? p[2] : p[1])).join(', ')} (표본 내 · 세금·수수료 제외).`
        : '표본이 부족해 판정할 수 없습니다.';
      splitLine = `<div>💵 목돈 투입 방식 (분할 − 일시, 첫 투입 1년 뒤)</div>
              <ul class="pl-4">${curSplits.map(x => `<li>• ${x.months}개월 분할 ${splitTxt(x.st)}</li>`).join('')}</ul>
              <div class="pl-4 text-slate-400">${concl}</div>`;
    }
    // 원화 투자자 기준(환노출) — 현재 등급의 격자 1년 평균을 같은 기간 달러 기준과 비교
    const kb = d.krwBasis;
    const kCur = kb?.byTier?.find(x => x.key === cur.tier.key);
    const krwLine = (kCur && kCur.krw !== null && kCur.usd !== null)
      ? `💱 원화 환산(환노출, ${esc(kb.from.slice(0, 4))}~${esc(kb.to.slice(0, 4))}): 이 국면 이후 1년 격자 평균 <b class="font-num">${sgn(kCur.krw)}%</b> (같은 기간 달러 기준 ${sgn(kCur.usd)}%, 1년간 원/달러 평균 ${kCur.fx1yAvg !== null ? sgn(kCur.fx1yAvg) + '%' : '-'}) · 판정 ${esc(kCur.evidence?.label || '-')}`
      : '';
    if (vBox) {
      vBox.className = `border rounded-xl p-3.5 sm:p-4 space-y-2.5 ${t.box}`;
      vBox.innerHTML = `
        <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 sm:gap-3">
          <div class="space-y-1.5 min-w-0 sm:flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm sm:text-base font-bold ${t.text}">${esc(cur.tier.badge)}</span>
              <span class="text-[10px] text-slate-400">(과거 지표 참고 · 투자 권유 아님)</span>
              <span class="text-[11px] font-num text-slate-300 bg-slate-900/90 px-2 py-0.5 rounded border border-slate-700">기준일 ${esc(d.asOf)}</span>
              ${trPill}
              <span class="text-[10px] text-slate-400 bg-slate-900/70 px-2 py-0.5 rounded border border-slate-800">VIX ${d.vix.value.toFixed(1)}(${esc(vixTag)}) · VXN ${d.vxn.value.toFixed(1)}(${esc(vxnTag)})</span>
              ${stalePill}
            </div>
            ${stabPill ? `<div class="flex flex-wrap gap-1.5">${stabPill}</div>` : ''}
            <p class="text-xs text-slate-200 font-medium">${esc(cur.guidance?.text || cur.tier.action)}</p>
            ${riskBlock}
            ${statLine ? `<p class="text-[11px] text-slate-300">${statLine}</p>` : ''}
            ${evLine ? `<p class="text-[11px] text-slate-300">${evLine}</p>` : ''}
            ${evWarn ? `<p class="text-[11px] text-amber-200 bg-amber-950/40 border border-amber-800/60 rounded-lg px-2.5 py-1.5 leading-relaxed">${esc(evWarn)}</p>` : ''}
            ${causeLine ? `<p class="text-[11px] text-slate-300 leading-relaxed">${causeLine}</p>` : ''}
            ${splitLine ? `<div class="text-[11px] text-slate-300 leading-relaxed">${splitLine}</div>` : ''}
            ${krwLine ? `<p class="text-[11px] text-slate-300 leading-relaxed">${krwLine}</p>` : ''}
          </div>
          <div class="order-first sm:order-none shrink-0 flex items-baseline justify-between gap-2 sm:block sm:text-right">
            <div class="text-[10px] text-slate-400">시장 상태 점수</div>
            <div class="text-2xl sm:text-3xl font-bold font-num ${t.text}">${cur.score.toFixed(1)}<span class="text-xs text-slate-400 font-normal"> / 100</span></div>
          </div>
        </div>
        <ul class="space-y-1 pt-2 border-t border-slate-800/70 text-[11px] text-slate-300">${(cur.reasons || []).map(r => `<li class="leading-relaxed">• ${esc(r)}</li>`).join('')}</ul>`;
    }

    if (pGrid) {
      pGrid.innerHTML = cur.pillars.map(p => {
        const pc = p.score >= 72 ? 'emerald' : p.score >= 60 ? 'cyan' : p.score >= 47 ? 'slate' : p.score >= 35 ? 'amber' : 'rose';
        const pt = tone[pc];
        return `
        <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
          <div class="flex items-center justify-between gap-1">
            <span class="text-[11px] font-bold text-slate-200 truncate">${esc(p.label)}</span>
            <span class="text-[10px] text-slate-500 font-num">${Math.round(p.weight * 100)}%</span>
          </div>
          <div class="flex items-baseline justify-between font-num">
            <span class="text-sm font-bold ${pt.text}">${p.score.toFixed(1)}점</span>
          </div>
          <div class="w-full bg-slate-900 rounded-full h-1.5 overflow-hidden border border-slate-800">
            <div class="${pt.bar} h-1.5 rounded-full" style="width:${Math.max(0, Math.min(100, p.score)).toFixed(0)}%"></div>
          </div>
        </div>`;
      }).join('');
    }

    if (iBody) {
      const sp = d.sp500, nq = d.ndx, ig = d.integrated;
      const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
      const statePill = (label, c) => `<span class="text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap ${tone[c].pill}">${esc(label)}</span>`;
      const rows = [
        ['현재 지수 (종가)', sp.close.toLocaleString(undefined, { maximumFractionDigits: 1 }), nq.close.toLocaleString(undefined, { maximumFractionDigits: 1 }), `동조 ${cur.above200Cnt}/2 (200일선↑)`, cur.isStructuralBear ? statePill('구조적 약세', 'rose') : (cur.above200Cnt === 2 ? statePill('양대 추세 양호', 'emerald') : statePill('단기 괴리/조정', 'cyan'))],
        ['200일선 이격도', pct(sp.disp200), pct(nq.disp200), pct(ig.disp200), ig.disp200 > 12 ? statePill('과열 구간', 'rose') : (ig.disp200 > 4 ? statePill('완만한 상승', 'slate') : (ig.disp200 >= -5 ? statePill('추세선 근처 조정', 'emerald') : (ig.disp200 >= -16 ? statePill('약세 조정권', 'amber') : statePill('깊은 과매도', 'cyan'))))],
        ['50일선 이격 / 크로스', `${pct(sp.disp50)} (${pct(sp.cross)})`, `${pct(nq.disp50)} (${pct(nq.cross)})`, `${pct(ig.disp50)} (${pct(ig.cross)})`, cur.goldenCnt === 2 ? statePill('양대 골든크로스', 'emerald') : (cur.goldenCnt === 0 ? statePill('양대 데드크로스', 'rose') : statePill('혼조 크로스', 'amber'))],
        ['52주 고점 대비 낙폭', `${sp.dd252.toFixed(1)}%`, `${nq.dd252.toFixed(1)}%`, `${ig.dd252.toFixed(1)}%`, ig.dd252 <= -15 ? statePill('큰 낙폭', 'cyan') : (ig.dd252 <= -3 ? statePill('보통 조정', 'emerald') : statePill('고점 부근', 'slate'))],
        ['12개월 수익률 (사이클)', pct(sp.mom252), pct(nq.mom252), pct(ig.mom252), ig.mom252 >= 38 ? statePill('장기 과열 경계', 'rose') : (ig.mom252 >= 0 && ig.mom252 <= 18 ? statePill('보통 상승폭', 'emerald') : statePill('모멘텀 재조정', 'amber'))],
        ['일간 / 주간 RSI (14)', `${sp.rsi14.toFixed(1)} / ${sp.rsiW14.toFixed(1)}`, `${nq.rsi14.toFixed(1)} / ${nq.rsiW14.toFixed(1)}`, `${ig.rsi14.toFixed(1)} / ${ig.rsiW14.toFixed(1)}`, ig.rsiW14 < 38 || ig.rsi14 < 35 ? statePill('과매도 구간', 'emerald') : (ig.rsi14 > 68 && ig.rsiW14 > 64 ? statePill('과열 경계', 'rose') : statePill('중립', 'slate'))],
        ['20일 볼린저 위치', `${sp.boll20 >= 0 ? '+' : ''}${sp.boll20.toFixed(2)}`, `${nq.boll20 >= 0 ? '+' : ''}${nq.boll20.toFixed(2)}`, `${ig.boll20 >= 0 ? '+' : ''}${ig.boll20.toFixed(2)}`, ig.boll20 <= -0.5 ? statePill('하단 인접', 'emerald') : (ig.boll20 >= 0.8 ? statePill('상단 과열', 'amber') : statePill('밴드 중앙', 'slate'))],
        ['VIX / VXN 공포지수', `${d.vix.value.toFixed(1)} (${vixTag})`, `${d.vxn.value.toFixed(1)} (${vxnTag})`, `EWMA21 평균 ${ig.rv21.toFixed(1)}%`, d.vix.value >= 28 || d.vxn.value >= 34 ? statePill('고공포 구간', 'emerald') : (d.vix.value < 14 && d.vxn.value < 17 ? statePill('저변동 안일', 'amber') : statePill('보통', 'slate'))],
        ['변동성 충격비율 (EWMA 21/252)', `${sp.volRatio.toFixed(2)}배`, `${nq.volRatio.toFixed(2)}배`, `${ig.volRatio.toFixed(2)}배`, ig.volRatio >= 1.45 && (ig.dd252 <= -4 || ig.disp50 < 0 || ig.rsi14 < 50) ? statePill('급성 공포충격', 'emerald') : (ig.volRatio < 0.72 && ig.rv21 < 13 ? statePill('극단 저변동', 'amber') : statePill('보통', 'slate'))]
      ];
      iBody.innerHTML = rows.map(([nm, sv, qv, iv, st]) => `
        <tr class="hover:bg-slate-800/40">
          <td class="px-3 py-2 font-semibold text-slate-200 whitespace-nowrap">${esc(nm)}</td>
          <td class="px-3 py-2 font-num text-emerald-300/90 whitespace-nowrap">${esc(sv)}</td>
          <td class="px-3 py-2 font-num text-cyan-300/90 whitespace-nowrap">${esc(qv)}</td>
          <td class="px-3 py-2 font-num font-bold text-amber-200 whitespace-nowrap">${esc(iv)}</td>
          <td class="px-3 py-2 whitespace-nowrap">${st}</td>
        </tr>`).join('');
    }

    if (bBody) {
      const fp = (v, dec = 1) => v === null || v === undefined ? '-' : `${v >= 0 ? '+' : ''}${v.toFixed(dec)}%`;
      const decLabels = d.decadeLabels || Object.keys(d.tierStats[0]?.decades || {});
      const halfLabels = d.halfLabels || ['86-05', '06-'];
      const decTh = document.getElementById('timingDecadeTh');
      if (decTh) decTh.textContent = `시대별 1년 (${decLabels.join(' / ')})`;
      const halfTh = document.getElementById('timingHalfTh');
      if (halfTh) halfTh.textContent = `전후반(${halfLabels.join(' / ')})`;
      bBody.innerHTML = d.tierStats.map(s => {
        const isActive = s.key === cur.tier.key;
        const st = tone[s.tone] || tone.slate;
        const dTxt = decLabels.map(dk => {
          const dv = s.decades[dk];
          return (!dv || dv.avg === null) ? '-' : `${dv.avg >= 0 ? '+' : ''}${dv.avg.toFixed(0)}%`;
        }).join(' / ');
        const hTxt = `${fp(s.half1.avg, 1)} / ${fp(s.half2.avg, 1)}`;
        const c6 = s.avg6m === null ? 'text-slate-400' : (s.avg6m >= 0 ? 'text-emerald-300' : 'text-rose-300');
        const c1 = s.avg1y === null ? 'text-slate-400' : (s.avg1y >= 0 ? 'text-emerald-300' : 'text-rose-300');
        const ce = s.epScaled1y === null || s.epScaled1y === undefined ? 'text-slate-400' : (s.epScaled1y >= 0 ? 'text-emerald-300' : 'text-rose-300');
        const cn = s.nonOverlap1y === null || s.nonOverlap1y === undefined ? 'text-slate-400' : (s.nonOverlap1y >= 0 ? 'text-emerald-300' : 'text-rose-300');
        const ciCell = s.nonOverlapCI ? `${s.nonOverlapCI[0].toFixed(0)}~${s.nonOverlapCI[1].toFixed(0)}%` : '-';
        const evLv = s.evidence?.level || 'insufficient';
        const evPill = `<span class="text-[10px] px-1.5 py-0.5 rounded border ${evTone(evLv).pill}">${esc(s.evidence?.label || '-')}</span>`;
        const vsTxt = s.vsRest ? `${fp(s.vsRest.diff)}p <span class="text-[10px] text-slate-400">(p=${s.vsRest.p.toFixed(2)}${s.vsRest.pAdj !== undefined ? ` · 보정 ${s.vsRest.pAdj.toFixed(2)}` : ''})</span>` : '-';
        return `
        <tr class="${isActive ? st.box + ' font-bold' : 'hover:bg-slate-800/30'}">
          <td class="px-2.5 py-2 whitespace-nowrap"><span class="text-[10px] px-1.5 py-0.5 rounded border ${st.pill}">${esc(s.badge)}</span> <span class="text-[10px] text-slate-400">(${esc(s.rangeLabel)})</span>${isActive ? ' <span class="text-[9px] text-amber-300">◀ 현재</span>' : ''}</td>
          <td class="px-2.5 py-2 whitespace-nowrap text-slate-300">${s.episodes ?? 0}회 · ${s.count.toLocaleString()}일 (${s.sharePct.toFixed(1)}%)</td>
          <td class="px-2.5 py-2 whitespace-nowrap ${cn}">${fp(s.nonOverlap1y)} <span class="text-[10px] text-slate-400">(n≈${s.nonOverlapN ?? 0} · ${ciCell})</span></td>
          <td class="px-2.5 py-2 whitespace-nowrap text-slate-200">${vsTxt} ${evPill}</td>
          <td class="px-2.5 py-2 whitespace-nowrap ${c6}">${fp(s.avg6m)}</td>
          <td class="px-2.5 py-2 whitespace-nowrap ${c1}">${fp(s.avg1y)} <span class="text-[10px] text-slate-400">(${fp(s.med1y)} / ${s.win1y !== null ? s.win1y.toFixed(0) + '%' : '-'})</span></td>
          <td class="px-2.5 py-2 whitespace-nowrap ${ce}">${fp(s.epScaled1y)} <span class="text-[10px] text-slate-400">(${fp(s.epFirst1y)} / ${s.epScaledWin1y !== null && s.epScaledWin1y !== undefined ? s.epScaledWin1y.toFixed(0) + '%' : '-'})</span></td>
          <td class="px-2.5 py-2 whitespace-nowrap text-cyan-300">${fp(s.avg2yAnn)}</td>
          <td class="px-2.5 py-2 whitespace-nowrap text-slate-200">${fp(s.avg3yAnn)}</td>
          <td class="px-2.5 py-2 whitespace-nowrap text-rose-300">${s.avg1yDD !== null ? s.avg1yDD.toFixed(1) + '%' : '-'} <span class="text-amber-300">/ ${s.retPerDD !== null ? s.retPerDD.toFixed(2) : '-'}</span></td>
          <td class="px-2.5 py-2 whitespace-nowrap text-[11px] text-slate-300">${esc(dTxt)}</td>
          <td class="px-2.5 py-2 whitespace-nowrap text-[11px] text-slate-300">${esc(hTxt)}</td>
        </tr>`;
      }).join('');
    }

    if (eBox) {
      const ic = ev?.ic;
      if (!ev || !ic) {
        eBox.innerHTML = '';
      } else {
        const verdict = evSupported
          ? `<div class="text-emerald-200 bg-emerald-950/40 border border-emerald-800/60 rounded px-2.5 py-1.5">✅ 점수와 향후 1년 총수익 사이의 양(+)의 관계가 비중첩 격자 표본 기준 5% 수준에서 확인됩니다. 단, 같은 데이터로 규칙을 만든 <b>표본 내</b> 결과이므로 미래 성과를 보장하지 않습니다.</div>`
          : `<div class="text-amber-200 bg-amber-950/40 border border-amber-800/60 rounded px-2.5 py-1.5">⚠️ <b>1년 창 겹침을 보정하면 점수와 향후 1년 수익의 관계가 통계적으로 확인되지 않습니다.</b> 아래 표의 '향후 6개월·1년·2년·3년' 등 하루하루의 수익 창이 겹치는 평균은 표본 수가 부풀려져 등급 간 차이가 실제보다 뚜렷해 보이므로 참고용으로만 보세요.</div>`;
        eBox.innerHTML = `
          <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
            <div class="font-bold text-slate-100">🔬 겹침 보정 검증 — 등급 판정의 통계적 근거</div>
            <div>• 점수–향후 1년 총수익 순위상관(스피어만 ρ): <b class="font-num">${sgn(ic.rho, 2)}</b> <span class="text-slate-400">(95% 구간 ${sgn(ic.lo, 2)} ~ ${sgn(ic.hi, 2)}, p=${ic.p.toFixed(2)} · 252거래일 간격 표본 약 ${Math.round(ic.nPerPhase)}개 × 시작 위상 ${ic.phases}개 평균, 위상별 ${sgn(ic.phaseMin, 2)} ~ ${sgn(ic.phaseMax, 2)})</span></div>
            <div>• 등급별 판정: 방향성 등급 <b>${ev.tiersTested}개 중 ${ev.tiersSignificant}개</b>만 나머지 기간과 5% 유의수준에서 구분됨 (${ev.tiersTested}개 동시 검정 Holm 보정)</div>
            <div>• 등급 순서: 겹치는 표본 평균은 ${ev.overlapOrderMonotone ? '등급 순서대로 정렬' : '등급 순서와 일부 불일치'}, 격자 표본 평균은 ${ev.nonOverlapOrderMonotone ? '등급 순서대로 정렬' : `<b>순서가 깨짐</b> (${ev.orderPairs}쌍 중 ${ev.orderConcordant}쌍만 일치)`}</div>
            ${verdict}
            <div class="text-[10px] text-slate-500">방법: 1년 수익 창이 겹치지 않는 252거래일 간격 격자로 표본을 뽑되, 시작일에 따라 결과가 흔들리지 않게 시작 위상 252개의 평균을 썼습니다(신호 첫날부터 1년을 잠그는 방식은 경계를 처음 스친 날이 표본을 독점해 장기 국면과 하루짜리 신호가 같은 1표가 됩니다). 등급과 나머지 기간의 차이는 겹치는 1년 창의 자기상관을 반영한 Hansen–Hodrick HAC 표준오차로 검정하고, 방향성 등급 ${ev.tiersTested}개를 동시에 검정하므로 Holm 방식으로 p 값을 보정했습니다. n≈ 는 HAC 분산에서 역산한 독립 환산 표본 수이며, ${ev.minN}개 미만은 '표본 부족'으로 표시합니다. 등급은 경계를 2점 넘어서야 바뀌므로, 각 등급에는 표에 적힌 점수 구간을 2점까지 벗어난 날도 약 5~14% 섞여 있습니다.</div>
          </div>`;
      }
    }

    if (wBox) {
      const w = d.waitAnalysis;
      const ciTxt = (ci) => (ci && ci.lo !== null && ci.hi !== null) ? ` <span class="text-slate-400">(95% 구간 ${sgn(ci.lo, 2)}~${sgn(ci.hi, 2)}%p, 독립 환산 n≈${Math.round(ci.nEff)})</span>` : '';
      const c1 = w?.edge1yCI;
      const waitVerdict = (c1 && c1.lo !== null && c1.hi !== null)
        ? ((c1.lo > 0 || c1.hi < 0)
          ? `1년 창 겹침을 보정해도 평균 차이가 0과 구분됩니다(${c1.lo > 0 ? '대기 우위' : '즉시 투입 우위'}). 단, 같은 데이터로 기준을 정한 표본 내 결과입니다.`
          : '1년 창 겹침을 보정하면 대기와 즉시 투입의 평균 차이는 0과 통계적으로 구분되지 않습니다. 승률만 보고 투입을 미루지 마세요.')
        : '시행 간 1년 창이 겹쳐 독립 표본이 적으므로 참고용으로만 보세요.';
      wBox.innerHTML = w && w.trials > 0
        ? `<div class="bg-slate-950/90 border border-cyan-900/50 rounded-lg px-3 py-2 text-[11px] text-slate-300 leading-relaxed space-y-1">
            <div>⏳ <b class="text-cyan-300">기회비용 비교 (사후 검증)</b>: 점수 47점 미만(과열·약세) 진입 <b>${w.trials}회</b>(21거래일 간격 · 1년 창 중첩)에서 현금(당시 미국 단기금리${w.avgCashAnnPct !== null && w.avgCashAnnPct !== undefined ? `, 대기 중 평균 연 ${w.avgCashAnnPct.toFixed(1)}%` : ''}) 대기 후 60점 이상 전환 또는 최대 ${w.maxWaitMonths}개월 시 투입 vs 즉시 일시 투입 → 평균 대기 <b>${w.avgWaitDays.toFixed(0)}거래일</b> · 1년 승률 <b>${w.winPct.toFixed(1)}%</b> · 1년 평균 초과수익 <b class="${w.edge1y >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${sgn(w.edge1y, 2)}%p</b>${ciTxt(c1)} · 3년 연환산 <b class="${w.edge3yAnn >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${sgn(w.edge3yAnn, 2)}%p</b>${ciTxt(w.edge3yCI)}</div>
            <div class="text-[10px] text-slate-400">${esc(waitVerdict)}</div>
          </div>`
        : '';
    }

    const sBox = document.getElementById('timingSplitBox');
    if (sBox) {
      const plans = d.splitAnalysis?.plans || [];
      if (!plans.length) sBox.innerHTML = '';
      else {
        const cell = (st) => st
          ? `<span class="${st.mean >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${sgn(st.mean, 2)}%p</span> <span class="text-[10px] text-slate-400">(${st.lo !== null ? sgn(st.lo, 1) : '-'}~${st.hi !== null ? sgn(st.hi, 1) : '-'} · n≈${st.nEff !== null ? Math.round(st.nEff) : '-'} · 분할 승 ${st.winPct.toFixed(0)}%)</span> <span class="text-[10px] px-1.5 py-0.5 rounded border ${splitTone(st)}">${splitVerdict(st)}</span>`
          : '-';
        const rows = [...d.tierStats.map(s => ({ label: `<span class="text-[10px] px-1.5 py-0.5 rounded border ${(tone[s.tone] || tone.slate).pill}">${esc(s.badge)}</span>${s.key === cur.tier.key ? ' <span class="text-[9px] text-amber-300">◀ 현재</span>' : ''}`, key: s.key })), { label: '<b>전체 거래일</b>', key: '__all' }];
        sBox.innerHTML = `
          <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
            <div class="font-bold text-slate-100">💵 목돈 투입 방식 비교 — 일시 투입 vs 3·6개월 분할 (사후 검증)</div>
            <div class="overflow-x-auto"><table class="w-full text-[11px] text-left min-w-[640px]">
              <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-2 py-1.5">투입 시작 국면</th>${plans.map(p => `<th class="px-2 py-1.5">${p.months}개월 분할 − 일시 (95% 구간 · 독립 환산 n · 분할이 나았던 날)</th>`).join('')}</tr></thead>
              <tbody class="divide-y divide-slate-800/60 font-num">${rows.map(r => `<tr class="${r.key === cur.tier.key ? 'bg-slate-800/40' : ''}"><td class="px-2 py-1.5 whitespace-nowrap">${r.label}</td>${plans.map(p => `<td class="px-2 py-1.5 whitespace-nowrap">${cell(r.key === '__all' ? p.all : p.byTier?.[r.key])}</td>`).join('')}</tr>`).join('')}</tbody>
            </table></div>
            <div class="text-[10px] text-slate-500">방법: 매 거래일을 투입 시작일로 보고, 목돈을 한 번에 넣은 경우와 21거래일 간격으로 3회·6회 균등하게 나눠 넣은 경우(남은 돈은 당시 미국 단기금리 현금)의 첫 투입일부터 252거래일 뒤 평가액 차이(%p)를 S&amp;P 500·나스닥 100 50:50 총수익으로 계산했습니다. 시작일이 매일이라 1년 창이 겹치므로 95% 구간은 Hansen–Hodrick(251시차) 겹침 보정으로 계산했고, 구간이 0을 포함하면 '구분 불가'입니다. 같은 데이터로 등급을 만든 표본 내 결과이며 세금·수수료·환율은 반영하지 않았습니다. 분할의 효과는 수익보다 투입 직후 큰 하락을 맞을 위험을 줄이는 데 있으므로, 평균이 낮아도 심리적으로 버티기 어렵다면 분할을 택할 수 있습니다.</div>
          </div>`;
      }
    }

    const rBox = document.getElementById('timingRiskBox');
    if (rBox) {
      if (!rk) rBox.innerHTML = '';
      else {
        const icTxt = (x) => (x ? `<b class="font-num">${sgn(x.rho, 2)}</b> <span class="text-slate-400">(95% 구간 ${sgn(x.lo, 2)}~${sgn(x.hi, 2)})</span>` : '-');
        const p1 = (v, dec = 1) => (v === null || v === undefined ? '-' : `${v.toFixed(dec)}%`);
        rBox.innerHTML = `
          <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
            <div class="font-bold text-slate-100">📉 3개월 하락 위험 눈금 — 변동성 수준별 이후 3개월</div>
            <div class="overflow-x-auto"><table class="w-full text-[11px] text-left min-w-[620px]">
              <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-2 py-1.5">위험 단계</th><th class="px-2 py-1.5">${Math.abs(rk.dropThreshold)}% 이상 하락 비율 (95% 구간)</th><th class="px-2 py-1.5">나머지 기간과의 차이</th><th class="px-2 py-1.5">이후 3개월 변동성</th><th class="px-2 py-1.5">최대 하락 평균 · 나쁜 10%</th><th class="px-2 py-1.5">하락 비율 2005년까지 / 이후</th></tr></thead>
              <tbody class="divide-y divide-slate-800/60 font-num">${rk.levels.map((x, k) => `<tr class="${k === rk.current.level ? 'bg-slate-800/40' : ''}">
                <td class="px-2 py-1.5 whitespace-nowrap"><span class="text-[10px] px-1.5 py-0.5 rounded border ${(tone[x.tone] || tone.slate).pill}">${esc(x.label)}</span>${k === rk.current.level ? ' <span class="text-[9px] text-amber-300">◀ 현재</span>' : ''}</td>
                <td class="px-2 py-1.5 whitespace-nowrap"><b>${p1(x.dropPct, 0)}</b> <span class="text-[10px] text-slate-400">(${x.ci ? `${x.ci[0].toFixed(0)}~${x.ci[1].toFixed(0)}%` : '-'} · ${x.days.toLocaleString()}일)</span></td>
                <td class="px-2 py-1.5 whitespace-nowrap">${x.vsRest ? `${sgn(x.vsRest.diff, 0)}%p <span class="text-[10px] text-slate-400">(보정 p=${x.vsRest.pAdj.toFixed(2)})</span>` : '-'}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${p1(x.volAfter)}</td>
                <td class="px-2 py-1.5 whitespace-nowrap text-rose-300">${p1(x.worstAvg)} · ${p1(x.worstP10)}</td>
                <td class="px-2 py-1.5 whitespace-nowrap">${p1(x.half1, 0)} / ${p1(x.half2, 0)}</td></tr>`).join('')}</tbody>
            </table></div>
            <div>• 현재 변동성과의 순위상관: 이후 3개월 변동성 ${icTxt(rk.ic.vol)}, 3개월 최대 하락 폭 ${icTxt(rk.ic.drop)}, 3개월 수익 ${icTxt(rk.ic.ret)}</div>
            <div class="text-[10px] text-slate-500">방법: S&amp;P 500·나스닥 100의 21일 변동성(EWMA) 평균이 그날까지의 과거 중 몇 번째로 높은지를 20%씩 다섯 단계로 나눴습니다(미래 정보 없음, ${esc(rk.from.slice(0, 4))}~${esc(rk.to.slice(0, 4))}). 하락 비율은 50:50으로 투입한 뒤 63거래일 안에 한 번이라도 진입가(총수익, 달러)보다 ${Math.abs(rk.dropThreshold)}% 이상 내려간 날의 비율입니다. 3개월 창의 겹침은 등급표와 같은 방법으로 보정했고 5개 단계 동시 검정은 Holm 방식으로 보정했습니다. 상관은 겹치지 않는 표본 약 ${rk.ic.vol?.n ?? '-'}개 기준입니다. '낮음'과 '매우 낮음'은 하락 비율이 서로 비슷하며, 위험이 낮다고 하락이 없다는 뜻은 아닙니다.</div>
          </div>`;
      }
    }

    const cBox = document.getElementById('timingCauseBox');
    if (cBox) {
      const rows = causes.map(c => {
        const ts = c.vsRest, wt = c.wait;
        const wv = !wt?.ci || wt.ci.lo === null || wt.ci.hi === null ? '판정 불가' : wt.ci.lo > 0 ? '대기 우위' : wt.ci.hi < 0 ? '즉시 투입 우위' : '구분 불가';
        return `<tr class="${c.key === cur.cause ? 'bg-slate-800/40' : ''}">
          <td class="px-2 py-1.5 whitespace-nowrap"><span class="text-[10px] px-1.5 py-0.5 rounded border ${(tone[c.tone] || tone.slate).pill}">${esc(c.label)}</span>${c.key === cur.cause ? ' <span class="text-[9px] text-amber-300">◀ 현재</span>' : ''}</td>
          <td class="px-2 py-1.5 whitespace-nowrap">${c.count.toLocaleString()}일 (${c.sharePct.toFixed(1)}%)</td>
          <td class="px-2 py-1.5 whitespace-nowrap ${c.mean1y !== null && c.mean1y >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${c.mean1y !== null ? sgn(c.mean1y) + '%' : '-'} <span class="text-[10px] text-slate-400">(n≈${c.nEff} · ${ciPct(c.ci)})</span></td>
          <td class="px-2 py-1.5 whitespace-nowrap">${ts ? `${sgn(ts.diff)}%p <span class="text-[10px] text-slate-400">(p=${ts.p.toFixed(2)}${ts.pAdj !== undefined ? ` · 보정 ${ts.pAdj.toFixed(2)}` : ''})</span>` : '-'} <span class="text-[10px] px-1.5 py-0.5 rounded border ${evTone(c.evidence?.level).pill}">${esc(c.evidence?.label || '-')}</span></td>
          <td class="px-2 py-1.5 whitespace-nowrap">${wt ? `${sgn(wt.edge1y, 2)}%p <span class="text-[10px] text-slate-400">(${wt.trials}회${wt.ci && wt.ci.lo !== null ? ` · ${sgn(wt.ci.lo, 1)}~${sgn(wt.ci.hi, 1)}` : ''})</span> <span class="text-[10px] px-1.5 py-0.5 rounded border ${tone.slate.pill}">${wv}</span>` : '-'}</td>
        </tr>`;
      }).join('');
      cBox.innerHTML = causes.some(c => c.count > 0) ? `
        <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
          <div class="font-bold text-slate-100">🔀 47점 미만을 원인별로 나누면 — 과열형 vs 약세형</div>
          <div class="overflow-x-auto"><table class="w-full text-[11px] text-left min-w-[640px]">
            <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-2 py-1.5">원인</th><th class="px-2 py-1.5">표본(비중)</th><th class="px-2 py-1.5">격자 표본 1년 (독립 환산 n · 95% 구간)</th><th class="px-2 py-1.5">나머지 기간 대비 · 판정</th><th class="px-2 py-1.5">대기 − 즉시 투입, 1년 뒤</th></tr></thead>
            <tbody class="divide-y divide-slate-800/60 font-num">${rows}</tbody>
          </table></div>
          <div class="text-[10px] text-slate-500">점수가 낮은 이유는 두 가지입니다. ${causes.map(c => `<b>${esc(c.label)}</b>은 ${esc(c.desc)}`).join(', ')}입니다. 위 등급표의 35~47점·0~35점 평균은 이 둘을 합친 값이라, 지금 상황과 다른 쪽의 성과가 섞여 있습니다. 두 유형 모두 겹침 보정 검정은 등급표와 같은 방법이며(2개 동시 검정 Holm 보정), 대기는 60점 이상 전환 또는 최대 6개월 뒤 투입한 결과입니다.</div>
        </div>` : '';
    }

    const dBox = document.getElementById('timingDcaBox');
    if (dBox) {
      const cb = d.contribution;
      if (!cb) dBox.innerHTML = '';
      else {
        const steady = cb.rules.filter(r => r.winPct >= 90);
        const col = (v) => (v >= 0 ? 'text-emerald-300' : 'text-rose-300');
        dBox.innerHTML = `
          <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
            <div class="font-bold text-slate-100">📅 매월 적립금을 점수로 조절했다면 — 매월 전액 투입과 비교</div>
            <div class="overflow-x-auto"><table class="w-full text-[11px] text-left min-w-[520px]">
              <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-2 py-1.5">규칙 (같은 예산)</th><th class="px-2 py-1.5">${cb.horizonYears}년 뒤 자산 차이 평균 (중앙값)</th><th class="px-2 py-1.5">최저 ~ 최고</th><th class="px-2 py-1.5">규칙이 나았던 비율</th><th class="px-2 py-1.5">${esc(cb.from.slice(0, 4))}~${esc(cb.to.slice(0, 4))} 전체</th></tr></thead>
              <tbody class="divide-y divide-slate-800/60 font-num">${cb.rules.map(r => `<tr><td class="px-2 py-1.5 min-w-[118px] sm:min-w-[190px] font-sans">${esc(r.label)}</td><td class="px-2 py-1.5 whitespace-nowrap ${col(r.mean)}">${sgn(r.mean, 2)}% <span class="text-[10px] text-slate-400">(${sgn(r.median, 2)}%)</span></td><td class="px-2 py-1.5 whitespace-nowrap">${sgn(r.min)}% ~ ${sgn(r.max)}%</td><td class="px-2 py-1.5 whitespace-nowrap">${r.winPct.toFixed(0)}%</td><td class="px-2 py-1.5 whitespace-nowrap ${col(r.full)}">${sgn(r.full, 2)}%</td></tr>`).join('')}</tbody>
            </table></div>
            <div class="text-slate-200">${steady.length ? `${steady.map(r => `'${esc(r.label)}'`).join(', ')} 규칙은 ${cb.horizonYears}년 창의 90% 이상에서 매월 전액 투입보다 나았습니다(표본 내).` : `어느 규칙도 매월 전액 투입을 꾸준히(${cb.horizonYears}년 창의 90% 이상) 이기지 못했습니다. 정기 적립금은 점수와 무관하게 그대로 넣는 편이 과거 자료에 맞습니다.`}</div>
            <div class="text-[10px] text-slate-500">방법: 매월 첫 거래일에 같은 금액이 들어온다고 보고, 전 거래일 종가까지의 점수로 투입 여부를 정했습니다(미래 정보 없음). 투입하지 않은 돈은 당시 미국 단기금리 현금이며 마지막 날 자산에 포함합니다. S&amp;P 500·나스닥 100 50:50 총수익(달러) 기준이고, 시작 월을 한 달씩 옮긴 ${cb.windows}개 창을 모았습니다. 창이 서로 겹쳐 독립 표본은 약 ${cb.independent.toFixed(0)}개뿐이므로 비율은 참고용입니다. 세금·수수료·환율은 반영하지 않았습니다.</div>
          </div>`;
      }
    }

    const kBox = document.getElementById('timingKrwBox');
    if (kBox) {
      const kb2 = d.krwBasis;
      if (!kb2) kBox.innerHTML = '';
      else {
        const rows = d.tierStats.map(s => {
          const k = kb2.byTier.find(x => x.key === s.key);
          if (!k) return '';
          const lv = k.evidence?.level || 'insufficient';
          const tst = k.test;
          return `<tr class="${s.key === cur.tier.key ? 'bg-slate-800/40' : ''}">
            <td class="px-2 py-1.5 whitespace-nowrap"><span class="text-[10px] px-1.5 py-0.5 rounded border ${(tone[s.tone] || tone.slate).pill}">${esc(s.badge)}</span>${s.key === cur.tier.key ? ' <span class="text-[9px] text-amber-300">◀ 현재</span>' : ''}</td>
            <td class="px-2 py-1.5 whitespace-nowrap">${k.usd !== null ? sgn(k.usd) + '%' : '-'}</td>
            <td class="px-2 py-1.5 whitespace-nowrap ${k.krw !== null && k.krw >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${k.krw !== null ? sgn(k.krw) + '%' : '-'} <span class="text-[10px] text-slate-400">(n≈${k.nEff}${k.krwCI ? ` · ${sgn(k.krwCI[0], 0)}~${sgn(k.krwCI[1], 0)}%` : ''})</span></td>
            <td class="px-2 py-1.5 whitespace-nowrap">${k.fx1yAvg !== null ? sgn(k.fx1yAvg) + '%' : '-'}</td>
            <td class="px-2 py-1.5 whitespace-nowrap">${tst ? `${sgn(tst.diff)}%p <span class="text-[10px] text-slate-400">(p=${tst.p.toFixed(2)}${tst.pAdj !== undefined ? ` · 보정 ${tst.pAdj.toFixed(2)}` : ''})</span>` : '-'} <span class="text-[10px] px-1.5 py-0.5 rounded border ${evTone(lv).pill}">${esc(k.evidence?.label || '-')}</span></td>
          </tr>`;
        }).join('');
        kBox.innerHTML = `
          <div class="bg-slate-950/90 border border-slate-700 rounded-lg px-3 py-2.5 text-[11px] text-slate-300 leading-relaxed space-y-1.5">
            <div class="font-bold text-slate-100">💱 원화 투자자 기준(환노출) 검증 — ${esc(kb2.from.slice(0, 4))}~${esc(kb2.to.slice(0, 4))}</div>
            <div class="overflow-x-auto"><table class="w-full text-[11px] text-left min-w-[640px]">
              <thead class="text-slate-400 border-b border-slate-800"><tr><th class="px-2 py-1.5">국면</th><th class="px-2 py-1.5">달러 기준 격자 1년</th><th class="px-2 py-1.5">원화 환산 격자 1년 (n · 95% 구간)</th><th class="px-2 py-1.5">이후 1년 원/달러</th><th class="px-2 py-1.5">원화 기준 나머지 대비 · 판정</th></tr></thead>
              <tbody class="divide-y divide-slate-800/60 font-num">${rows}</tbody>
            </table></div>
            <div class="text-[10px] text-slate-500">환헤지하지 않은 미국 지수 ETF(국내 상장 포함)를 원화로 산 경우입니다. 향후 1년 달러 총수익에 같은 기간 원/달러 환율 변화를 곱했고, 자유변동환율제가 시행되고 일간 환율이 있는 ${esc(kb2.from)} 이후만 계산했습니다(달러 기준 열도 같은 기간). 공포 국면에는 원화가 약세였다가 이후 회복하는 경향이 있어 달러 기준보다 국면 간 차이가 줄어들 수 있습니다. 환헤지(H) 상품은 달러 기준에 헤지 비용·금리차를 더한 결과에 가깝습니다.</div>
          </div>`;
      }
    }

    if (lBox) {
      lBox.innerHTML = d.landmarks.length
        ? `<div class="text-[11px] font-bold text-slate-300 pt-1">주요 역사적 변곡점 판정 검증</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">${d.landmarks.map(l => {
          const lt = tone[MarketTimingEngine.TIERS.find(x => x.key === l.tierKey)?.tone] || tone.slate;
          return `<div class="bg-slate-950/90 border border-slate-800 rounded-lg p-2 flex flex-col gap-0.5">
            <div class="flex items-center justify-between gap-1"><span class="font-bold text-slate-200 truncate">${esc(l.event)}</span><span class="font-num font-bold ${lt.text}">${l.score.toFixed(0)}점</span></div>
            <div class="flex items-center justify-between text-[10px] text-slate-400"><span>${esc(l.date)} · ${esc(l.tierLabel)}</span><span class="font-num ${l.fwd1y === null ? '' : (l.fwd1y >= 0 ? 'text-emerald-400' : 'text-rose-400')}">1Y ${l.fwd1y === null ? '-' : (l.fwd1y >= 0 ? '+' : '') + l.fwd1y.toFixed(0) + '%'}</span></div>
          </div>`;
        }).join('')}</div>`
        : `<p class="text-[11px] text-slate-500 pt-1">선택된 시세 구간에 해당하는 주요 역사적 변곡점이 없습니다.</p>`;
    }

    if (this.timingTab === 'chart') this.renderTimingChart();
  }

  static renderTimingChart() {
    if (typeof Chart === 'undefined' || !this.timingData?.available) return;
    const canvas = document.getElementById('timingChart');
    if (!canvas || !canvas.getContext) return;
    const h = this.timingData.history;
    if (!h || !h.dates || !h.dates.length) return;
    const lastD = h.dates[h.dates.length - 1];
    const lastYr = parseInt(lastD.substring(0, 4), 10);
    let minD = '1985-01-01';
    if (this.timingChartRange === '3y') minD = `${lastYr - 3}${lastD.substring(4)}`;
    else if (this.timingChartRange === '10y') minD = `${lastYr - 10}${lastD.substring(4)}`;
    else if (this.timingChartRange === '2000') minD = '2000-01-01';
    const labels = [], scores = [], comp = [];
    for (let i = 0; i < h.dates.length; i++) {
      if (h.dates[i] < minD) continue;
      labels.push(h.dates[i]);
      scores.push(h.scores[i]);
      comp.push(h.compIndex[i]);
    }
    if (this.timingChartInstance) { this.timingChartInstance.destroy(); this.timingChartInstance = null; }
    if (!labels.length) return;
    const narrow = (canvas.parentElement?.clientWidth || 1024) < 480;
    const logTick = this.logTick([comp], v => Number(v).toLocaleString());
    this.timingChartInstance = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: '시장 상태 점수', data: scores, yAxisID: 'yScore', borderColor: '#22d3ee', backgroundColor: 'rgba(34,211,238,0.08)', fill: true, borderWidth: 1.8, pointRadius: 0 },
          { label: '공포·급락 경계 (72)', data: labels.map(() => 72), yAxisID: 'yScore', borderColor: 'rgba(52,211,153,0.55)', borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
          { label: '극단 과열·약세 경계 (35)', data: labels.map(() => 35), yAxisID: 'yScore', borderColor: 'rgba(248,113,113,0.55)', borderDash: [4, 4], borderWidth: 1, pointRadius: 0 },
          { label: 'S&P500+나스닥100 지수 (로그)', data: comp, yAxisID: 'yIndex', borderColor: '#fbbf24', borderWidth: 1.5, pointRadius: 0 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: this.legendLabels(narrow) },
          tooltip: {
            callbacks: {
              label: (c) => c.dataset.yAxisID === 'yScore'
                ? ` ${c.dataset.label}: ${c.raw == null ? '-' : c.raw.toFixed(1)}점`
                : ` ${c.dataset.label}: ${c.raw == null ? '-' : c.raw.toFixed(1)}`
            }
          }
        },
        scales: {
          x: { grid: { color: '#1e293b' }, ticks: { color: '#64748b', maxTicksLimit: narrow ? 6 : 10 } },
          yScore: { type: 'linear', position: 'left', min: 0, max: 100, grid: { color: '#1e293b' }, ticks: { color: '#22d3ee', callback: v => `${v}점` } },
          yIndex: { type: 'logarithmic', position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#fbbf24', callback: logTick } }
        }
      }
    });
  }
}

window.addEventListener('load', () => {
  if (typeof EMBEDDED_OFFLINE_MARKET_DB === 'undefined') {
    ToastNotifier.show('offline_market_db.js 를 찾지 못했습니다. 네트워크 시세로 대체하며 느리거나 실패할 수 있습니다.', 'warning');
  }
  UIController.init();
});

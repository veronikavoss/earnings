// worker.js / cloudflare_worker_single.js
// Cloudflare Worker (https://earnings.bad-none.workers.dev/) 단독 실행용 통합 코드
// Cloudflare 대시보드 -> Workers -> 'earnings' -> '코드 편집(Edit code)'에 그대로 복사/붙여넣기하여 배포할 수 있습니다.

let cachedTickerMap = null;

// 1. SEC EDGAR 통합 재무제표 파서
function parseSecFacts(json, ticker) {
    const gaap = json?.facts?.['us-gaap'] || {};
    const ifrs = json?.facts?.['ifrs-full'] || {};
    const dei = json?.facts?.['dei'] || {};

    function getAllEntries(tagCandidates) {
        let all = [];
        for (const tag of tagCandidates) {
            const concept = gaap[tag] || ifrs[tag];
            if (concept && concept.units) {
                const unitKey = concept.units.USD ? 'USD' : Object.keys(concept.units)[0];
                if (unitKey && Array.isArray(concept.units[unitKey]) && concept.units[unitKey].length > 0) {
                    all.push(...concept.units[unitKey]);
                }
            }
        }
        return all;
    }

    const revEntries = getAllEntries([
        'RevenueFromContractWithCustomerExcludingAssessedTax',
        'SalesRevenueNet',
        'Revenues',
        'Revenue',
        'RevenueFromContractsWithCustomers',
        'RevenueFromSaleOfGoods',
        'RevenuesNetOfInterestExpense',
        'RevenueFromContractWithCustomerIncludingAssessedTax',
        'TotalRevenuesAndOtherIncome'
    ]);

    const opEntries = getAllEntries([
        'OperatingIncomeLoss',
        'OperatingIncome',
        'ProfitLossFromOperatingActivities',
        'OperatingProfitLoss',
        'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest',
        'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments',
        'ProfitLossBeforeTax',
        'NetIncomeLoss',
        'ProfitLoss'
    ]);

    const assetEntries = getAllEntries(['Assets']);
    const liabEntries = getAllEntries(['Liabilities']);
    const equityEntries = getAllEntries([
        'StockholdersEquity',
        'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
        'Equity',
        'EquityAttributableToOwnersOfParent'
    ]);
    const cashEntries = getAllEntries([
        'CashAndCashEquivalentsAtCarryingValue',
        'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
        'CashAndCashEquivalents'
    ]);
    const reEntries = getAllEntries([
        'RetainedEarningsAccumulatedDeficit',
        'RetainedEarnings'
    ]);

    let shareEntries = [];
    if (dei['EntityCommonStockSharesOutstanding']?.units?.shares) {
        shareEntries.push(...dei['EntityCommonStockSharesOutstanding'].units.shares);
    }
    if (gaap['CommonStockSharesOutstanding']?.units?.shares) {
        shareEntries.push(...gaap['CommonStockSharesOutstanding'].units.shares);
    }
    if (ifrs['NumberOfSharesOutstanding']?.units?.shares) {
        shareEntries.push(...ifrs['NumberOfSharesOutstanding'].units.shares);
    }

    const annualForms = ['10-K', '20-F', '40-F'];
    const annualMap = new Map();
    revEntries.forEach(item => {
        if (annualForms.includes(item.form) && item.end && item.val != null) {
            if (item.start) {
                const days = (new Date(item.end) - new Date(item.start)) / (1000 * 60 * 60 * 24);
                if (days < 300) return;
            }
            const date = item.end;
            if (!annualMap.has(date)) annualMap.set(date, { fiscalDateEnding: date });
            if (!annualMap.get(date).totalRevenue) annualMap.get(date).totalRevenue = String(item.val);
        }
    });

    opEntries.forEach(item => {
        if (annualForms.includes(item.form) && item.end && item.val != null) {
            if (item.start) {
                const days = (new Date(item.end) - new Date(item.start)) / (1000 * 60 * 60 * 24);
                if (days < 300) return;
            }
            const date = item.end;
            if (!annualMap.has(date)) annualMap.set(date, { fiscalDateEnding: date });
            if (!annualMap.get(date).operatingIncome) annualMap.get(date).operatingIncome = String(item.val);
        }
    });

    const annualReports = Array.from(annualMap.values())
        .filter(r => r.totalRevenue != null || r.operatingIncome != null)
        .sort((a, b) => new Date(b.fiscalDateEnding) - new Date(a.fiscalDateEnding));

    const quarterlyMap = new Map();
    revEntries.forEach(item => {
        if (item.end && item.val != null) {
            let isQuarter = false;
            if (item.start) {
                const days = (new Date(item.end) - new Date(item.start)) / (1000 * 60 * 60 * 24);
                if (days >= 60 && days <= 125) isQuarter = true;
            } else if (item.form === '10-Q' || item.form === '6-K') {
                isQuarter = true;
            }
            if (isQuarter) {
                const date = item.end;
                if (!quarterlyMap.has(date)) quarterlyMap.set(date, { fiscalDateEnding: date });
                if (!quarterlyMap.get(date).totalRevenue) quarterlyMap.get(date).totalRevenue = String(item.val);
            }
        }
    });

    opEntries.forEach(item => {
        if (item.end && item.val != null) {
            let isQuarter = false;
            if (item.start) {
                const days = (new Date(item.end) - new Date(item.start)) / (1000 * 60 * 60 * 24);
                if (days >= 60 && days <= 125) isQuarter = true;
            } else if (item.form === '10-Q' || item.form === '6-K') {
                isQuarter = true;
            }
            if (isQuarter) {
                const date = item.end;
                if (!quarterlyMap.has(date)) quarterlyMap.set(date, { fiscalDateEnding: date });
                if (!quarterlyMap.get(date).operatingIncome) quarterlyMap.get(date).operatingIncome = String(item.val);
            }
        }
    });

    // 4분기(Q4) 자동 차감 복원
    annualReports.forEach(ann => {
        const annDate = ann.fiscalDateEnding;
        if (quarterlyMap.has(annDate)) return;

        const annRev = Number(ann.totalRevenue);
        const annOp = Number(ann.operatingIncome);
        if (isNaN(annRev) && isNaN(annOp)) return;

        const annTime = new Date(annDate).getTime();
        const prevQuarters = Array.from(quarterlyMap.values()).filter(q => {
            const qTime = new Date(q.fiscalDateEnding).getTime();
            const diffDays = (annTime - qTime) / (1000 * 60 * 60 * 24);
            return diffDays > 30 && diffDays <= 330;
        }).sort((a, b) => new Date(b.fiscalDateEnding) - new Date(a.fiscalDateEnding));

        if (prevQuarters.length >= 3) {
            const q123 = prevQuarters.slice(0, 3);
            let sumRev = 0, hasRev = true;
            let sumOp = 0, hasOp = true;

            for (const q of q123) {
                if (q.totalRevenue != null && !isNaN(Number(q.totalRevenue))) {
                    sumRev += Number(q.totalRevenue);
                } else {
                    hasRev = false;
                }
                if (q.operatingIncome != null && !isNaN(Number(q.operatingIncome))) {
                    sumOp += Number(q.operatingIncome);
                } else {
                    hasOp = false;
                }
            }

            const q4Data = { fiscalDateEnding: annDate };
            if (!isNaN(annRev) && hasRev && annRev >= sumRev) {
                q4Data.totalRevenue = String(annRev - sumRev);
            }
            if (!isNaN(annOp) && hasOp) {
                q4Data.operatingIncome = String(annOp - sumOp);
            }

            if (q4Data.totalRevenue != null || q4Data.operatingIncome != null) {
                quarterlyMap.set(annDate, q4Data);
            }
        }
    });

    const quarterlyReports = Array.from(quarterlyMap.values())
        .filter(r => r.totalRevenue != null || r.operatingIncome != null)
        .sort((a, b) => new Date(b.fiscalDateEnding) - new Date(a.fiscalDateEnding));

    function getLatestInstant(entries) {
        if (!entries || entries.length === 0) return null;
        const sorted = [...entries].sort((a, b) => new Date(b.end || b.filed) - new Date(a.end || a.filed));
        return sorted[0]?.val != null ? String(sorted[0].val) : null;
    }

    const latestBalance = {
        fiscalDateEnding: quarterlyReports[0]?.fiscalDateEnding || annualReports[0]?.fiscalDateEnding || '',
        totalAssets: getLatestInstant(assetEntries),
        totalLiabilities: getLatestInstant(liabEntries),
        totalShareholderEquity: getLatestInstant(equityEntries),
        cashAndCashEquivalentsAtCarryingValue: getLatestInstant(cashEntries),
        retainedEarnings: getLatestInstant(reEntries),
        commonStockSharesOutstanding: getLatestInstant(shareEntries)
    };

    return {
        annualReports,
        quarterlyReports,
        latestBalance
    };
}

const POPULAR_CIK_FALLBACK = {
    'AAPL': '320193',
    'NVDA': '1045810',
    'MSFT': '789019',
    'TSLA': '1318605',
    'AMZN': '1018724',
    'GOOGL': '1652044',
    'GOOG': '1652044',
    'META': '1326801',
    'MU': '723125',
    'AMD': '2488',
    'INTC': '50863',
    'NFLX': '1065280',
    'AVGO': '1730168',
    'IBM': '51143',
    'QCOM': '804328',
    'TSM': '1046179',
    'ASML': '937966',
    'BABA': '1577552',
    'NVO': '353278',
    'TM': '1094517',
    'SONY': '313838',
    'ARM': '1973239',
    'CPNG': '1834584',
    'JPM': '19617',
    'BAC': '70858',
    'PLTR': '1321655',
    'COIN': '1679788',
    'SMCI': '1375365',
    'LLY': '59478',
    'PFE': '78003',
    'MRK': '310158',
    'JNJ': '200406',
    'ABBV': '1551152'
};

function populateTickerMap(map, list) {
    if (!Array.isArray(list)) list = Object.values(list || {});
    list.forEach(item => {
        if (item?.ticker && item?.cik_str != null) {
            const t = item.ticker.toUpperCase().trim();
            const cik = String(item.cik_str);
            map.set(t, cik);
            if (t.includes('-')) {
                map.set(t.replace(/-/g, '.'), cik);
                map.set(t.replace(/-/g, ''), cik);
            }
            if (t.includes('.')) {
                map.set(t.replace(/\./g, '-'), cik);
                map.set(t.replace(/\./g, ''), cik);
            }
        }
    });
}

async function getTickerMap(requestOrigin, env) {
    if (cachedTickerMap && cachedTickerMap.size > 0) {
        return cachedTickerMap;
    }

    const map = new Map();
    Object.entries(POPULAR_CIK_FALLBACK).forEach(([t, c]) => {
        map.set(t, c);
        if (t.includes('-')) map.set(t.replace(/-/g, '.'), c);
    });

    if (env?.ASSETS) {
        try {
            const assetRes = await env.ASSETS.fetch(new URL('/company_tickers.json', requestOrigin));
            if (assetRes.ok) {
                const data = await assetRes.json();
                populateTickerMap(map, data);
                cachedTickerMap = map;
                return map;
            }
        } catch (e) {}
    }

    try {
        const ghRes = await fetch('https://raw.githubusercontent.com/veronikavoss/earnings/main/company_tickers.json');
        if (ghRes.ok) {
            const data = await ghRes.json();
            populateTickerMap(map, data);
            cachedTickerMap = map;
            return map;
        }
    } catch (e) {}

    return map;
}

async function handleSecApi(request, env) {
    const url = new URL(request.url);
    const ticker = (url.searchParams.get('ticker') || '').trim().toUpperCase();

    if (!ticker) {
        return new Response(JSON.stringify({ ok: false, error: 'ticker 파라미터가 필요합니다.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }

    try {
        const tickerMap = await getTickerMap(url.origin, env);
        let cik = tickerMap.get(ticker)
               || tickerMap.get(ticker.replace(/\./g, '-'))
               || tickerMap.get(ticker.replace(/-/g, '.'))
               || tickerMap.get(ticker.replace(/[\.\-]/g, ''));

        if (!cik) {
            return new Response(JSON.stringify({ ok: false, error: `티커 '${ticker}'의 CIK 정보를 찾을 수 없습니다. 올바른 미국 상장 기업 티커인지 확인해 주세요.` }), {
                status: 404,
                headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
            });
        }

        const paddedCik = String(cik).padStart(10, '0');
        const secUrl = `https://data.sec.gov/api/xbrl/companyfacts/CIK${paddedCik}.json`;

        let secRes;
        let attempts = 0;
        while (attempts < 2) {
            attempts++;
            try {
                secRes = await fetch(secUrl, {
                    headers: {
                        'User-Agent': 'EarningsViewer admin@earningsviewer.io',
                        'Accept-Encoding': 'gzip, deflate'
                    }
                });
                if (secRes.ok) break;
                if (secRes.status === 404) {
                    return new Response(JSON.stringify({ ok: false, error: `해당 기업('${ticker}')은 SEC에 등록된 10-K/10-Q/20-F XBRL 재무제표 공시가 없습니다. (ETF, 스팩, 펀드 등은 개별 기업 재무제표가 공시되지 않습니다.)` }), {
                        status: 404,
                        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
                    });
                }
                if (secRes.status === 429) {
                    return new Response(JSON.stringify({ ok: false, error: 'SEC EDGAR 요청 한도(초당 10회) 초과로 잠시 지연되었습니다. 1~2초 후 다시 시도해 주세요.' }), {
                        status: 429,
                        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
                    });
                }
            } catch (err) {
                if (attempts >= 2) throw err;
                await new Promise(r => setTimeout(r, 600));
            }
        }

        if (!secRes || !secRes.ok) {
            return new Response(JSON.stringify({ ok: false, error: `SEC EDGAR 응답 오류: HTTP ${secRes ? secRes.status : '네트워크 오류'}` }), {
                status: secRes ? secRes.status : 500,
                headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
            });
        }

        const factsJson = await secRes.json();
        const parsed = parseSecFacts(factsJson, ticker);

        const result = {
            ok: true,
            ticker,
            cik: paddedCik,
            entityName: factsJson.entityName || ticker,
            source: 'SEC EDGAR',
            income: {
                annualReports: parsed.annualReports,
                quarterlyReports: parsed.quarterlyReports
            },
            balance: {
                annualReports: [parsed.latestBalance],
                quarterlyReports: [parsed.latestBalance]
            }
        };

        return new Response(JSON.stringify(result), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=604800, s-maxage=604800'
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || '서버 오류' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
}

// 2. 한·미·일 공식 기준금리(정책금리) + CPI(소비자물가 YoY) 실시간 & 5년 시계열 통합 API
async function fetchPolicyRatesData() {
    const now = new Date();
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 5);
    const startStr = start.toISOString().slice(0, 10);
    const endStr = now.toISOString().slice(0, 10);
    const cpiStart = new Date(now);
    cpiStart.setFullYear(cpiStart.getFullYear() - 6);
    const cpiStartMonth = cpiStart.toISOString().slice(0, 7);
    const fredStartStr = cpiStart.toISOString().slice(0, 10);

    const [nyRes, bisRes, bokRes, bisCpiRes, fredCpiRes] = await Promise.allSettled([
        fetch(`https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${startStr}&endDate=${endStr}`, {
            headers: { 'Accept': 'application/json', 'User-Agent': 'EarningsViewer/1.0' }
        }).then(r => r.ok ? r.json() : null),
        fetch(`https://stats.bis.org/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/D.JP+KR?startPeriod=${startStr}&detail=dataonly&format=csv`, {
            headers: { 'Accept': 'text/csv', 'User-Agent': 'EarningsViewer/1.0' }
        }).then(r => r.ok ? r.text() : null),
        fetch('https://www.bok.or.kr/portal/main/main.do', {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' }
        }).then(r => r.ok ? r.text() : null),
        fetch(`https://stats.bis.org/api/v2/data/dataflow/BIS/WS_LONG_CPI/1.0/M.US+JP+KR.771?startPeriod=${cpiStartMonth}&detail=dataonly&format=csv`, {
            headers: { 'Accept': 'text/csv', 'User-Agent': 'EarningsViewer/1.0' }
        }).then(r => r.ok ? r.text() : null),
        fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS&cosd=${fredStartStr}`, {
            headers: { 'Accept': 'text/csv', 'User-Agent': 'EarningsViewer/1.0' }
        }).then(r => r.ok ? r.text() : null)
    ]);

    const history = { US: [], JP: [], KR: [] };
    const rates = {};
    const cpiHistory = { US: [], JP: [], KR: [] };
    const cpi = {};

    // Helper: 전월(30일 전) 대비 변동폭 계산 (동결 시 0, 3국 모두 한국 기준금리와 동일 포맷)
    function summarizeSeries(series) {
        if (!series || series.length === 0) return null;
        const latest = series[series.length - 1];
        const refDate = new Date(latest.date + 'T00:00:00Z');
        refDate.setUTCDate(refDate.getUTCDate() - 30);
        const monthAgoStr = refDate.toISOString().slice(0, 10);

        let prevMonthVal = series[0].value;
        for (let i = series.length - 1; i >= 0; i--) {
            if (series[i].date <= monthAgoStr) {
                prevMonthVal = series[i].value;
                break;
            }
        }
        const momDiff = Number((latest.value - prevMonthVal).toFixed(4));
        return { latest, momDiff };
    }

    // 1) 미국 연준 기준금리 (NY Fed 공식 EFFR Target Top / 단일 %)
    if (nyRes.status === 'fulfilled' && nyRes.value && Array.isArray(nyRes.value.refRates)) {
        history.US = nyRes.value.refRates
            .filter(r => r.effectiveDate && (r.targetRateTo != null || r.percentRate != null))
            .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
            .map(r => {
                const topVal = r.targetRateTo != null ? Number(r.targetRateTo) : Number(r.percentRate);
                return {
                    date: r.effectiveDate,
                    dateStr: r.effectiveDate.replace(/-/g, ''),
                    value: Number(topVal.toFixed(4))
                };
            });

        const sum = summarizeSeries(history.US);
        if (sum) {
            rates.US = {
                label: '미국 기준금리',
                valText: `${sum.latest.value.toFixed(2)}%`,
                rawVal: sum.latest.value,
                chgVal: sum.momDiff,
                changeNum: sum.momDiff,
                effectiveDate: sum.latest.date
            };
        }
    }

    // 2) 일본 · 한국 기준금리 (BIS WS_CBPOL 5년 일별 시계열, 경량 dataonly CSV)
    if (bisRes.status === 'fulfilled' && typeof bisRes.value === 'string') {
        const parsed = { JP: [], KR: [] };
        for (const line of bisRes.value.split(/\r?\n/)) {
            const m = line.match(/^D,(JP|KR),(?:.*?,)?(\d{4}-\d{2}-\d{2}),(-?\d+(?:\.\d+)?)/);
            if (m) {
                const v = parseFloat(m[3]);
                if (!isNaN(v)) {
                    parsed[m[1]].push({
                        date: m[2],
                        dateStr: m[2].replace(/-/g, ''),
                        value: v
                    });
                }
            }
        }
        history.JP = parsed.JP.sort((a, b) => a.date.localeCompare(b.date));
        history.KR = parsed.KR.sort((a, b) => a.date.localeCompare(b.date));
    }

    // 3) 한국은행(BOK) 공식 메인 페이지 실시간 기준금리 보정 (금통위 당일 발표 즉시 반영)
    if (bokRes.status === 'fulfilled' && typeof bokRes.value === 'string') {
        const bokMatch = bokRes.value.match(/기준금리<\/strong>\s*<span[^>]*>\s*<span[^>]*>\s*<em>([0-9.]+)<\/em>/i);
        if (bokMatch) {
            const liveKr = parseFloat(bokMatch[1]);
            if (!isNaN(liveKr)) {
                const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
                const todayStr = kstNow.toISOString().slice(0, 10);
                const lastPt = history.KR[history.KR.length - 1];
                if (!lastPt || Math.abs(lastPt.value - liveKr) > 1e-6 || lastPt.date < todayStr) {
                    if (lastPt && lastPt.date === todayStr) {
                        lastPt.value = liveKr;
                    } else {
                        history.KR.push({
                            date: todayStr,
                            dateStr: todayStr.replace(/-/g, ''),
                            value: liveKr
                        });
                    }
                }
            }
        }
    }

    const jpSum = summarizeSeries(history.JP);
    if (jpSum) {
        rates.JP = {
            label: '일본 기준금리',
            valText: `${jpSum.latest.value.toFixed(2)}%`,
            rawVal: jpSum.latest.value,
            chgVal: jpSum.momDiff,
            changeNum: jpSum.momDiff,
            effectiveDate: jpSum.latest.date
        };
    }

    const krSum = summarizeSeries(history.KR);
    if (krSum) {
        rates.KR = {
            label: '한국 기준금리',
            valText: `${krSum.latest.value.toFixed(2)}%`,
            rawVal: krSum.latest.value,
            chgVal: krSum.momDiff,
            changeNum: krSum.momDiff,
            effectiveDate: krSum.latest.date
        };
    }

    // 4) 한·미·일 소비자물가지수(CPI, 전년 동월 대비 YoY %) 5년 월별 시계열 (BIS WS_LONG_CPI)
    if (bisCpiRes.status === 'fulfilled' && typeof bisCpiRes.value === 'string') {
        const parsedCpi = { US: [], JP: [], KR: [] };
        for (const line of bisCpiRes.value.split(/\r?\n/)) {
            const m = line.match(/^M,(US|JP|KR),771,(\d{4}-\d{2}),(-?\d+(?:\.\d+)?)/);
            if (m) {
                const v = parseFloat(m[3]);
                if (!isNaN(v)) {
                    parsedCpi[m[1]].push({
                        month: m[2],
                        date: `${m[2]}-01`,
                        dateStr: `${m[2].replace(/-/g, '')}01`,
                        value: Number(v.toFixed(2))
                    });
                }
            }
        }
        ['US', 'JP', 'KR'].forEach(c => {
            cpiHistory[c] = parsedCpi[c].sort((a, b) => a.month.localeCompare(b.month));
        });
    }

    // 5) FRED CPIAUCNS로 미국 CPI 최신 발표월 보정 (BIS 반영 지연 대비)
    if (fredCpiRes.status === 'fulfilled' && typeof fredCpiRes.value === 'string') {
        const idxByMonth = {};
        for (const line of fredCpiRes.value.split(/\r?\n/)) {
            const m = line.match(/^(\d{4}-\d{2})-\d{2},([0-9.]+)/);
            if (m) idxByMonth[m[1]] = parseFloat(m[2]);
        }
        const months = Object.keys(idxByMonth).sort();
        const lastBisMonth = cpiHistory.US.length > 0 ? cpiHistory.US[cpiHistory.US.length - 1].month : '';
        for (const ym of months) {
            if (ym > lastBisMonth) {
                const [y, mo] = ym.split('-');
                const prevYm = `${Number(y) - 1}-${mo}`;
                if (idxByMonth[prevYm] > 0) {
                    const yoy = ((idxByMonth[ym] / idxByMonth[prevYm]) - 1) * 100;
                    cpiHistory.US.push({
                        month: ym,
                        date: `${ym}-01`,
                        dateStr: `${ym.replace(/-/g, '')}01`,
                        value: Number(yoy.toFixed(2))
                    });
                }
            }
        }
    }

    const cpiLabels = { US: '미국 CPI', JP: '일본 CPI', KR: '한국 CPI' };
    ['US', 'JP', 'KR'].forEach(c => {
        const s = cpiHistory[c];
        if (s.length > 0) {
            const latest = s[s.length - 1];
            const prev = s.length >= 2 ? s[s.length - 2] : latest;
            const momDiff = Number((latest.value - prev.value).toFixed(2));
            cpi[c] = {
                label: cpiLabels[c],
                valText: `${latest.value.toFixed(2)}%`,
                rawVal: latest.value,
                chgVal: momDiff,
                changeNum: momDiff,
                effectiveDate: latest.month
            };
        }
    });

    return { ok: true, rates, history, cpi, cpiHistory };
}

async function handlePolicyRatesApi() {
    try {
        const data = await fetchPolicyRatesData();
        return new Response(JSON.stringify(data), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=1800, s-maxage=1800'
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || '기준금리 조회 오류' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
}

// 1-3. OECD 38개국 + BRICS 5개국 주요 경제 지표 (실시간 IMF + World Bank + OECD G1+GY + 내장 스냅샷 폴백)
const CM_FALLBACK_QUARTERS = ["2026-Q3", "2026-Q2", "2026-Q1", "2025-Q4"];
const CM_FALLBACK_ANNUAL_YEAR = 2025;
// [code, name, flag, group, gdpBillions, annualGrowth, yoyArr, qoqArr, gniPerCapita, debtToGdp]
const CM_COUNTRY_FALLBACK = [
    ["USA", "미국", "🇺🇸", "OECD", 30861.3, 2.3, [2.29, 2.19, 2.64, 2.05], [1.05, 0.55, 0.62, 0.05], 88810, 124.4],
    ["CHN", "중국", "🇨🇳", "BRICS", 19626.2, 5.0, [4.5, 4.3, 5.0, 4.5], [1.2, 0.9, 1.3, 1.1], 14230, 98.6],
    ["DEU", "독일", "🇩🇪", "OECD", 5115.6, 0.2, [1.14, 0.99, 0.63, 0.34], [0.12, 0.34, 0.41, 0.27], 60200, 62.7],
    ["JPN", "일본", "🇯🇵", "OECD", 4453.1, 1.2, [1.11, 1.07, 1.07, 0.93], [-0.19, 0.55, 0.5, 0.26], 38340, 204.8],
    ["GBR", "영국", "🇬🇧", "OECD", 4012.2, 1.2, [1.94, 1.37, 0.84, 0.8], [0.74, 0.53, 0.64, 0.01], 54550, 102.1],
    ["IND", "인도", "🇮🇳", "BRICS", 3909.0, 7.8, [8.08, 8.14, 8.24, 7.74], [1.97, 1.89, 2.12, 1.86], 2760, 84.3],
    ["FRA", "프랑스", "🇫🇷", "OECD", 3382.6, 0.9, [-0.24, 0.49, 0.73, 1.1], [-0.24, -0.02, -0.2, 0.22], 48630, 115.5],
    ["RUS", "러시아", "🇷🇺", "BRICS", 2572.3, 1.0, [null, null, null, null], [null, null, null, null], 15960, 16.6],
    ["ITA", "이탈리아", "🇮🇹", "OECD", 2550.1, 0.5, [0.95, 1.11, 0.94, 0.94], [0.07, 0.19, 0.34, 0.34], 42080, 137.1],
    ["CAN", "캐나다", "🇨🇦", "OECD", 2321.2, 1.9, [1.62, 1.4, 0.01, 0.72], [0.54, 1.01, 0.22, -0.15], 56420, 113.6],
    ["BRA", "브라질", "🇧🇷", "BRICS", 2279.9, 2.3, [1.1, 2.31, 2.28, 2.38], [-0.39, 0.34, 1.03, 0.12], 10550, 93.3],
    ["ESP", "스페인", "🇪🇸", "OECD", 1908.6, 2.6, [2.66, 2.59, 2.6, 2.47], [0.63, 0.66, 0.61, 0.73], 37120, 100.5],
    ["KOR", "한국", "🇰🇷", "OECD", 1881.7, 1.1, [3.45, 3.76, 3.78, 1.73], [1.06, 0.63, 1.83, -0.11], 37880, 52.4],
    ["AUS", "호주", "🇦🇺", "OECD", 1840.8, 2.0, [1.91, 1.99, 2.33, 2.53], [0.34, 0.52, 0.26, 0.78], 64120, 51.9],
    ["MEX", "멕시코", "🇲🇽", "OECD", 1835.0, 0.5, [3.27, 2.1, 0.47, 1.51], [0.88, 1.61, -0.18, 0.93], 13730, 61.7],
    ["TUR", "튀르키예", "🇹🇷", "OECD", 1602.9, 3.7, [2.19, 2.42, 2.53, 3.22], [0.61, 1.05, 0.25, 0.27], 16300, 23.7],
    ["NLD", "네덜란드", "🇳🇱", "OECD", 1322.0, 1.6, [2.07, 1.79, 1.44, 1.41], [0.63, 0.67, 0.29, 0.47], 68530, 44.7],
    ["CHE", "스위스", "🇨🇭", "OECD", 1060.7, 1.6, [2.6, 2.3, 0.62, 1.03], [-0.06, 1.67, 0.49, 0.48], 110330, 40.1],
    ["POL", "폴란드", "🇵🇱", "OECD", 1040.5, 3.7, [3.64, 3.99, 3.59, 3.97], [0.84, 1.09, 0.59, 1.06], 25520, 59.7],
    ["BEL", "벨기에", "🇧🇪", "OECD", 725.1, 1.0, [0.79, 0.7, 0.82, 1.05], [0.35, 0.14, 0.19, 0.11], 59500, 107.9],
    ["IRL", "아일랜드", "🇮🇪", "OECD", 680.4, 8.0, [4.94, -0.11, -13.21, -0.08], [5.86, 10.65, -7.73, -2.91], 87360, 34.8],
    ["SWE", "스웨덴", "🇸🇪", "OECD", 676.5, 1.4, [2.82, 3.2, 2.23, 2.15], [0.48, 1.45, -0.12, 0.99], 63010, 34.5],
    ["ISR", "이스라엘", "🇮🇱", "OECD", 616.6, 3.5, [6.66, 7.84, 2.76, 4.9], [1.95, 4.04, -0.7, 1.27], 56180, 67.9],
    ["AUT", "오스트리아", "🇦🇹", "OECD", 580.1, 0.8, [0.41, 0.72, 1.18, 1.11], [0.15, -0.18, 0.27, 0.17], 60360, 81.4],
    ["NOR", "노르웨이", "🇳🇴", "OECD", 530.1, 1.1, [null, 1.6, 1.91, 1.97], [null, 0.67, 0.35, -0.58], 97310, 54.0],
    ["DNK", "덴마크", "🇩🇰", "OECD", 470.9, 3.5, [3.23, 4.81, 5.69, 3.2], [0.83, 0.8, 1.05, 0.51], 77190, 27.4],
    ["COL", "콜롬비아", "🇨🇴", "OECD", 457.1, 2.6, [0.49, 3.38, 2.32, 2.04], [-0.78, 1.23, 0.47, -0.41], 7900, 59.9],
    ["ZAF", "남아공", "🇿🇦", "BRICS", 427.1, 1.1, [1.25, 1.13, 1.96, 1.41], [0.43, -0.07, 0.53, 0.35], 6270, 78.4],
    ["CZE", "체코", "🇨🇿", "OECD", 391.8, 2.6, [1.66, 1.75, 2.09, 2.8], [0.61, 0.24, 0.1, 0.7], 32960, 44.2],
    ["CHL", "칠레", "🇨🇱", "OECD", 357.4, 2.5, [-2.15, -0.14, 0.3, 1.54], [-1.8, 0.05, -0.5, 0.09], 16960, 41.5],
    ["PRT", "포르투갈", "🇵🇹", "OECD", 346.4, 1.9, [2.45, 2.61, 2.35, 1.88], [0.3, 0.92, 0.24, 0.97], 29930, 89.7],
    ["FIN", "핀란드", "🇫🇮", "OECD", 318.2, 0.8, [1.51, 1.24, 1.1, 0.69], [0.26, 0.22, 0.68, 0.35], 55250, 88.4],
    ["GRC", "그리스", "🇬🇷", "OECD", 280.5, 2.1, [2.02, 1.8, 1.89, 2.13], [0.72, 0.44, 0.33, 0.52], 25360, 146.6],
    ["NZL", "뉴질랜드", "🇳🇿", "OECD", 259.5, 0.3, [null, 2.55, 1.67, 1.58], [null, 0.25, 0.92, 0.47], 46630, 54.7],
    ["HUN", "헝가리", "🇭🇺", "OECD", 247.1, 0.5, [1.45, 1.3, 1.71, 1.05], [0.37, 0.44, 0.51, 0.13], 23850, 74.6],
    ["SVK", "슬로바키아", "🇸🇰", "OECD", 154.4, 0.8, [0.53, 0.75, 0.93, 0.78], [0.06, 0.1, 0.17, 0.21], 26410, 61.4],
    ["CRI", "코스타리카", "🇨🇷", "OECD", 102.9, 4.6, [2.0, 2.93, 4.23, 4.48], [0.04, 0.96, 0.43, 0.56], 17930, 60.4],
    ["LUX", "룩셈부르크", "🇱🇺", "OECD", 101.1, 0.6, [0.92, 2.16, 3.09, 2.75], [0.51, -0.59, 0.6, 0.41], 95720, 26.5],
    ["LTU", "리투아니아", "🇱🇹", "OECD", 95.1, 2.9, [2.42, 3.94, 2.78, 3.12], [-0.83, 1.44, 0.15, 1.66], 30500, 39.5],
    ["SVN", "슬로베니아", "🇸🇮", "OECD", 80.4, 1.5, [3.38, 4.63, 3.31, 2.28], [0.27, 1.75, 0.69, 0.63], 35520, 65.1],
    ["LVA", "라트비아", "🇱🇻", "OECD", 48.6, 2.1, [2.62, 3.24, 2.78, 2.79], [0.47, 0.8, 0.67, 0.65], 24980, 46.9],
    ["EST", "에스토니아", "🇪🇪", "OECD", 47.3, 1.3, [2.87, 1.97, 2.68, 1.62], [0.95, 0.54, 1.04, 0.31], 32310, 24.0],
    ["ISL", "아이슬란드", "🇮🇸", "OECD", 38.5, 1.1, [-3.25, 1.08, 3.76, 2.05], [-3.53, -3.01, 5.33, -1.82], 89220, 56.7]
];
const CM_CODES_SET = new Set(CM_COUNTRY_FALLBACK.map(r => r[0]));
const CM_REAL_GDP_FALLBACK = {"USA":23222.8,"CHN":19401.3,"DEU":3685.9,"JPN":4764.3,"GBR":3364.7,"IND":3694.0,"FRA":2743.2,"RUS":1637.3,"ITA":2045.3,"CAN":1891.7,"BRA":2074.5,"ESP":1469.0,"KOR":1936.6,"AUS":1694.7,"MEX":1353.3,"TUR":1364.0,"NLD":937.2,"CHE":848.6,"POL":681.6,"BEL":539.1,"IRL":572.7,"SWE":583.0,"ISR":431.2,"AUT":424.4,"NOR":470.3,"DNK":373.9,"COL":372.7,"ZAF":369.9,"CZE":228.8,"CHL":296.0,"PRT":246.9,"FIN":253.8,"GRC":228.3,"NZL":220.1,"HUN":159.0,"SVK":108.1,"CRI":80.7,"LUX":71.0,"LTU":57.1,"SVN":56.2,"LVA":31.2,"EST":27.7,"ISL":23.1};
const CM_OECD_LIST = CM_COUNTRY_FALLBACK.filter(r => r[3] === 'OECD').map(r => r[0]).join('+');
const CM_BRICS_LIST = CM_COUNTRY_FALLBACK.filter(r => r[3] === 'BRICS').map(r => r[0]).join('+');
let cmMemoryCache = { data: null, expiresAt: 0 };

async function cmFetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function cmParseOecdDualXml(xml) {
    const result = { GY: {}, G1: {} };
    const seriesRegex = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = seriesRegex.exec(xml)) !== null) {
        const block = sm[1];
        const areaMatch = block.match(/id="REF_AREA"\s+value="([A-Z0-9_]+)"/);
        const trMatch = block.match(/id="TRANSFORMATION"\s+value="(G1|GY)"/);
        if (!areaMatch || !trMatch) continue;
        const area = areaMatch[1];
        const tr = trMatch[1];
        if (!CM_CODES_SET.has(area)) continue;
        const adjMatch = block.match(/id="ADJUSTMENT"\s+value="([A-Z0-9_]+)"/);
        const adj = adjMatch ? adjMatch[1] : '';
        if (!result[tr][area]) result[tr][area] = {};
        const obsRegex = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = obsRegex.exec(block)) !== null) {
            const ob = om[1];
            const periodM = ob.match(/id="TIME_PERIOD"\s+value="(\d{4}-Q[1-4])"/);
            const valM = ob.match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/);
            if (periodM && valM) {
                const p = periodM[1];
                const v = Number(parseFloat(valM[1]).toFixed(2));
                if (result[tr][area][p] == null || adj === 'Y') result[tr][area][p] = v;
            }
        }
    }
    return result;
}

async function fetchCountryMacroData() {
    if (cmMemoryCache.data && Date.now() < cmMemoryCache.expiresAt) {
        return cmMemoryCache.data;
    }

    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const nowYear = new Date().getFullYear();
    const targetAnnualYear = nowYear - 1;
    const startQuarterPeriod = `${nowYear - 2}-Q1`;

    const [imfGdpRes, imfGrowthRes, imfDebtRes, wbGniRes, wbRealGdpRes, oecdQnaRes] = await Promise.allSettled([
        cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDPD', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_KD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD,/Q..${CM_OECD_LIST}...B1GQ......G1+GY.?startPeriod=${startQuarterPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null)
    ]);

    let g20Xml = null;
    try {
        await new Promise(r => setTimeout(r, 350));
        const g20Res = await cmFetchWithTimeout(
            `https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_G20,/Q..${CM_BRICS_LIST}...B1GQ......G1+GY.?startPeriod=${startQuarterPeriod}`,
            { headers: ua },
            9000
        );
        if (g20Res.ok) g20Xml = await g20Res.text();
    } catch (_) {
        g20Xml = null;
    }

    const imfGdp = imfGdpRes.status === 'fulfilled' ? imfGdpRes.value?.values?.NGDPD : null;
    const imfGrowth = imfGrowthRes.status === 'fulfilled' ? imfGrowthRes.value?.values?.NGDP_RPCH : null;
    const imfDebt = imfDebtRes.status === 'fulfilled' ? imfDebtRes.value?.values?.GGXWDG_NGDP : null;

    const wbGniMap = {};
    if (wbGniRes.status === 'fulfilled' && Array.isArray(wbGniRes.value?.value)) {
        for (const r of wbGniRes.value.value) {
            const c = r.REF_AREA;
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (CM_CODES_SET.has(c) && !isNaN(v) && (!wbGniMap[c] || y > wbGniMap[c].year)) {
                wbGniMap[c] = { year: y, value: Math.round(v) };
            }
        }
    }

    const wbRealGdpMap = {};
    if (wbRealGdpRes.status === 'fulfilled' && Array.isArray(wbRealGdpRes.value?.value)) {
        for (const r of wbRealGdpRes.value.value) {
            const c = r.REF_AREA;
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (CM_CODES_SET.has(c) && !isNaN(v) && (!wbRealGdpMap[c] || y > wbRealGdpMap[c].year)) {
                wbRealGdpMap[c] = { year: y, value: Number((v / 1e9).toFixed(1)) };
            }
        }
    }

    const parsedOecd = (oecdQnaRes.status === 'fulfilled' && typeof oecdQnaRes.value === 'string') ? cmParseOecdDualXml(oecdQnaRes.value) : { GY: {}, G1: {} };
    const parsedG20 = typeof g20Xml === 'string' ? cmParseOecdDualXml(g20Xml) : { GY: {}, G1: {} };
    const qYoyLive = { ...parsedG20.GY, ...parsedOecd.GY };
    const qQoqLive = { ...parsedG20.G1, ...parsedOecd.G1 };

    const qCounts = {};
    for (const c of Object.keys(qYoyLive)) {
        for (const q of Object.keys(qYoyLive[c])) qCounts[q] = (qCounts[q] || 0) + 1;
    }
    const liveQuarters = Object.entries(qCounts)
        .filter(([, cnt]) => cnt >= 15)
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 4)
        .map(([q]) => q);

    const hasLiveGdp = !!imfGdp && Object.keys(imfGdp).length > 30;
    const hasLiveGrowth = !!imfGrowth && Object.keys(imfGrowth).length > 30;
    const hasLiveDebt = !!imfDebt && Object.keys(imfDebt).length > 30;
    const hasLiveGni = Object.keys(wbGniMap).length >= 30;
    const hasLiveRealGdp = Object.keys(wbRealGdpMap).length >= 30;
    const hasLiveOecdQ = Object.keys(parsedOecd.GY).length >= 20 && liveQuarters.length === 4;
    const hasLiveBricsQ = Object.keys(parsedG20.GY).length >= 2;
    const quarters = hasLiveOecdQ ? liveQuarters : CM_FALLBACK_QUARTERS;

    const pickImfYear = (series, preferredYear) => {
        if (!series) return null;
        for (const y of [preferredYear, preferredYear - 1, preferredYear - 2]) {
            const val = series[String(y)];
            if (val != null && !isNaN(Number(val))) return { year: y, value: Number(val) };
        }
        return null;
    };

    let detectedAnnualYear = CM_FALLBACK_ANNUAL_YEAR;
    let detectedGniYear = CM_FALLBACK_ANNUAL_YEAR;
    let detectedRealGdpYear = CM_FALLBACK_ANNUAL_YEAR;

    const countries = CM_COUNTRY_FALLBACK.map(fb => {
        const [code, name, flag, group, fbGdp, fbGrowth, fbYoyArr, fbQoqArr, fbGni, fbDebt] = fb;
        const fbYoyMap = {};
        const fbQoqMap = {};
        CM_FALLBACK_QUARTERS.forEach((q, idx) => {
            fbYoyMap[q] = fbYoyArr[idx];
            fbQoqMap[q] = fbQoqArr[idx];
        });

        const gdpPicked = hasLiveGdp ? pickImfYear(imfGdp[code], targetAnnualYear) : null;
        const growthPicked = hasLiveGrowth ? pickImfYear(imfGrowth[code], targetAnnualYear) : null;
        const debtPicked = hasLiveDebt ? pickImfYear(imfDebt[code], targetAnnualYear) : null;
        const gniPicked = wbGniMap[code] || null;
        const realGdpPicked = wbRealGdpMap[code] || null;

        if (code === 'USA') {
            if (gdpPicked?.year) detectedAnnualYear = gdpPicked.year;
            if (gniPicked?.year) detectedGniYear = gniPicked.year;
            if (realGdpPicked?.year) detectedRealGdpYear = realGdpPicked.year;
        }

        const qYoyMap = {};
        const qQoqMap = {};
        for (const q of quarters) {
            const liveYoy = qYoyLive[code]?.[q];
            qYoyMap[q] = liveYoy != null ? liveYoy : (fbYoyMap[q] !== undefined ? fbYoyMap[q] : null);
            const liveQoq = qQoqLive[code]?.[q];
            qQoqMap[q] = liveQoq != null ? liveQoq : (fbQoqMap[q] !== undefined ? fbQoqMap[q] : null);
        }

        return {
            code,
            name,
            flag,
            group,
            gdpBillions: gdpPicked ? Number(gdpPicked.value.toFixed(1)) : fbGdp,
            gdpYear: gdpPicked ? gdpPicked.year : CM_FALLBACK_ANNUAL_YEAR,
            realGdpBillions: realGdpPicked ? realGdpPicked.value : (CM_REAL_GDP_FALLBACK[code] ?? null),
            realGdpYear: realGdpPicked ? realGdpPicked.year : CM_FALLBACK_ANNUAL_YEAR,
            annualGrowth: growthPicked ? Number(growthPicked.value.toFixed(1)) : fbGrowth,
            annualYear: growthPicked ? growthPicked.year : CM_FALLBACK_ANNUAL_YEAR,
            quarters: qYoyMap,
            quartersQoq: qQoqMap,
            gniPerCapita: gniPicked ? gniPicked.value : fbGni,
            gniYear: gniPicked ? gniPicked.year : CM_FALLBACK_ANNUAL_YEAR,
            debtToGdp: debtPicked ? Number(debtPicked.value.toFixed(1)) : fbDebt,
            debtYear: debtPicked ? debtPicked.year : CM_FALLBACK_ANNUAL_YEAR
        };
    });

    countries.sort((a, b) => (b.gdpBillions || 0) - (a.gdpBillions || 0));

    const liveCount = [hasLiveGdp, hasLiveGrowth, hasLiveDebt, hasLiveGni, hasLiveRealGdp, hasLiveOecdQ, hasLiveBricsQ].filter(Boolean).length;
    const sourceMode = liveCount === 7 ? 'live' : (liveCount > 0 ? 'hybrid' : 'snapshot');

    const payload = {
        ok: true,
        updatedAt: new Date().toISOString(),
        sourceMode,
        annualYear: detectedAnnualYear,
        gniYear: detectedGniYear,
        realGdpYear: detectedRealGdpYear,
        quarters,
        sources: {
            gdp: `IMF WEO (${detectedAnnualYear})`,
            realGdp: `World Bank (${detectedRealGdpYear}, 2015 불변가격)`,
            annualGrowth: `IMF WEO (${detectedAnnualYear})`,
            quarterly: 'OECD QNA (QoQ · YoY)',
            gniPerCapita: `World Bank (${detectedGniYear})`,
            debtToGdp: `IMF WEO (${detectedAnnualYear})`
        },
        countries
    };

    if (liveCount >= 4) {
        cmMemoryCache = { data: payload, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
    }
    return payload;
}

async function handleCountryMacroApi() {
    try {
        const data = await fetchCountryMacroData();
        return new Response(JSON.stringify(data), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400'
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || '주요국 경제 데이터 조회 오류' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);

        // CORS Preflight
        if (request.method === 'OPTIONS') {
            return new Response(null, {
                status: 204,
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'GET, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type'
                }
            });
        }

        // 1. /api/sec 요청 처리
        if (url.pathname === '/api/sec') {
            return handleSecApi(request, env);
        }

        // 1-2. /api/policy-rates 요청 처리 (한·미·일 기준금리)
        if (url.pathname === '/api/policy-rates') {
            return handlePolicyRatesApi();
        }

        // 1-3. /api/country-macro 요청 처리 (OECD 38 + BRICS 5 주요국 경제 데이터)
        if (url.pathname === '/api/country-macro') {
            return handleCountryMacroApi();
        }

        // 2. /api/status 상태 확인
        if (url.pathname === '/api/status') {
            return new Response(JSON.stringify({ ok: true, version: '2.0.0', platform: 'Cloudflare Worker' }), {
                headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
            });
        }

        // 3. /company_tickers.json 요청 처리
        if (url.pathname === '/company_tickers.json') {
            if (env?.ASSETS) {
                const asset = await env.ASSETS.fetch(request).catch(() => null);
                if (asset && asset.ok) return asset;
            }
            return fetch('https://raw.githubusercontent.com/veronikavoss/earnings/main/company_tickers.json');
        }

        // 4. 정적 HTML 페이지 서빙
        if (env?.ASSETS) {
            const asset = await env.ASSETS.fetch(request).catch(() => null);
            if (asset && asset.ok) return asset;
        }

        // 정적 에셋 바인딩이 없을 경우 GitHub 최신 index.html 서빙
        const htmlRes = await fetch('https://raw.githubusercontent.com/veronikavoss/earnings/main/index.html');
        return new Response(htmlRes.body, {
            status: 200,
            headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'public, max-age=120'
            }
        });
    }
};

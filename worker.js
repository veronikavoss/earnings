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

// 2. 한·미·일 공식 기준금리(정책금리) + CPI(소비자물가 YoY) 무중단 멀티소스 & 5년 시계열 통합 API
let prMemoryCache = { data: null, expiresAt: 0 };
let prLastGoodData = null;

async function prFetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function prMapBojCallToPolicy(rawVal) {
    if (rawVal < 0) return -0.10;
    if (rawVal < 0.15) return 0.05;
    return Number((Math.round(rawVal * 4) / 4).toFixed(2));
}

function prParseBokHistoryHtml(html, startStr, todayStr) {
    const tbodyMatch = html.match(/<tbody[\s\S]*?<\/tbody>/i);
    if (!tbodyMatch) return [];
    const changes = [];
    for (const tr of tbodyMatch[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
        const tds = [...tr[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(x => x[1].replace(/<[^>]+>/g, '').trim());
        if (tds.length >= 3) {
            const yr = tds[0].match(/^(\d{4})$/)?.[1];
            const md = tds[1].match(/(\d{1,2})월\s*(\d{1,2})일/);
            const rate = parseFloat(tds[2]);
            if (yr && md && !isNaN(rate)) {
                const date = `${yr}-${String(md[1]).padStart(2, '0')}-${String(md[2]).padStart(2, '0')}`;
                changes.push({ date, value: Number(rate.toFixed(4)) });
            }
        }
    }
    if (changes.length === 0) return [];
    changes.sort((a, b) => a.date.localeCompare(b.date));

    const dateSet = new Set([startStr, todayStr]);
    const ref30 = new Date(todayStr + 'T00:00:00Z');
    ref30.setUTCDate(ref30.getUTCDate() - 30);
    dateSet.add(ref30.toISOString().slice(0, 10));

    for (const ch of changes) {
        if (ch.date >= startStr && ch.date <= todayStr) {
            dateSet.add(ch.date);
            const prevD = new Date(ch.date + 'T00:00:00Z');
            prevD.setUTCDate(prevD.getUTCDate() - 1);
            const prevStr = prevD.toISOString().slice(0, 10);
            if (prevStr >= startStr) dateSet.add(prevStr);
        }
    }

    const cursor = new Date(startStr + 'T00:00:00Z');
    const endDt = new Date(todayStr + 'T00:00:00Z');
    while (cursor <= endDt) {
        dateSet.add(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 3);
    }

    const sortedDates = [...dateSet].filter(d => d >= startStr && d <= todayStr).sort();
    const series = [];
    let ci = 0;
    let activeVal = changes[0].value;
    for (const d of sortedDates) {
        while (ci < changes.length && changes[ci].date <= d) {
            activeVal = changes[ci].value;
            ci++;
        }
        series.push({ date: d, dateStr: d.replace(/-/g, ''), value: activeVal });
    }
    return series;
}

function prParseBojCallHtml(html, startStr) {
    const map = new Map();
    const re = /<tr[^>]*>\s*<t[dh][^>]*>\s*(\d{4})\/(\d{2})\/(\d{2})\s*<\/t[dh]>\s*<t[dh][^>]*>\s*(-?\d+(?:\.\d+)?)\s*<\/t[dh]>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        const date = `${m[1]}-${m[2]}-${m[3]}`;
        if (date < startStr) continue;
        const raw = parseFloat(m[4]);
        if (!isNaN(raw)) map.set(date, prMapBojCallToPolicy(raw));
    }
    return [...map.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, value]) => ({ date, dateStr: date.replace(/-/g, ''), value }));
}

function prParseOecdCpiXml(xml) {
    const isoToKey = { USA: 'US', JPN: 'JP', KOR: 'KR' };
    const byC = { US: {}, JP: {}, KR: {} };
    const sRe = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = sRe.exec(xml)) !== null) {
        const area = sm[1].match(/id="REF_AREA"\s+value="([^"]+)"/)?.[1];
        const key = isoToKey[area];
        if (!key) continue;
        const oRe = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = oRe.exec(sm[1])) !== null) {
            const periodM = om[1].match(/id="TIME_PERIOD"\s+value="(\d{4}-\d{2})"/);
            const valM = om[1].match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/);
            if (periodM && valM) {
                const v = parseFloat(valM[1]);
                if (!isNaN(v)) byC[key][periodM[1]] = Number(v.toFixed(2));
            }
        }
    }
    return byC;
}

async function fetchPolicyRatesData() {
    if (prMemoryCache.data && Date.now() < prMemoryCache.expiresAt) {
        return prMemoryCache.data;
    }

    const now = new Date();
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 5);
    const startStr = start.toISOString().slice(0, 10);
    const endStr = now.toISOString().slice(0, 10);
    const todayKstStr = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const cpiStart = new Date(now);
    cpiStart.setFullYear(cpiStart.getFullYear() - 6);
    const cpiStartMonth = cpiStart.toISOString().slice(0, 7);
    const fredStartStr = cpiStart.toISOString().slice(0, 10);
    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };

    const [
        nyRes,
        fredUsRateRes,
        bojCallRes,
        bokHistRes,
        bokMainRes,
        oecdCpiRes,
        fredCpiRes,
        bisRateRes,
        bisCpiRes,
        naverKr30yQuoteRes,
        naverKr30yChartRes
    ] = await Promise.allSettled([
        prFetchWithTimeout(`https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${startStr}&endDate=${endStr}`, { headers: { ...ua, Accept: 'application/json' } }, 8000).then(r => r.ok ? r.json() : null),
        prFetchWithTimeout(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFEDTARU&cosd=${startStr}`, { headers: { ...ua, Accept: 'text/csv' } }, 7000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout('https://www.stat-search.boj.or.jp/ssi/mtshtml/fm01_d_1_en.html', { headers: ua }, 9000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout('https://www.bok.or.kr/portal/singl/baseRate/list.do?dataSeCd=01&menuNo=200643', { headers: ua }, 8000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout('https://www.bok.or.kr/portal/main/main.do', { headers: ua }, 7000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.TPS,DSD_G20_PRICES@DF_G20_PRICES,/USA+JPN+KOR.M.N.CPI.PA._T.N.GY?startPeriod=${cpiStartMonth}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS&cosd=${fredStartStr}`, { headers: { ...ua, Accept: 'text/csv' } }, 7000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout(`https://stats.bis.org/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/D.JP+KR?startPeriod=${startStr}&detail=dataonly&format=csv`, { headers: { ...ua, Accept: 'text/csv' } }, 5000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout(`https://stats.bis.org/api/v2/data/dataflow/BIS/WS_LONG_CPI/1.0/M.US+JP+KR.771?startPeriod=${cpiStartMonth}&detail=dataonly&format=csv`, { headers: { ...ua, Accept: 'text/csv' } }, 5000).then(r => r.ok ? r.text() : null),
        prFetchWithTimeout('https://api.stock.naver.com/marketindex/bond/KR30YT=RR', { headers: ua }, 7000).then(r => r.ok ? r.json() : null),
        prFetchWithTimeout('https://m.stock.naver.com/front-api/chart/pricesByPeriod?reutersCode=KR30YT%3DRR&category=bond&chartInfoType=governmentBond&scriptChartType=areaYearFive', { headers: ua }, 8000).then(r => r.ok ? r.json() : null)
    ]);

    const history = { US: [], JP: [], KR: [] };
    const rates = {};
    const cpiHistory = { US: [], JP: [], KR: [] };
    const cpi = {};
    const sources = {};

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

    // 1) 미국 기준금리: 1순위 NYFed EFFR + 2순위 FRED DFEDTARU
    const usMap = new Map();
    if (fredUsRateRes.status === 'fulfilled' && typeof fredUsRateRes.value === 'string') {
        for (const line of fredUsRateRes.value.split(/\r?\n/)) {
            const m = line.match(/^(\d{4}-\d{2}-\d{2}),(-?\d+(?:\.\d+)?)/);
            if (m) {
                const v = parseFloat(m[2]);
                if (!isNaN(v)) usMap.set(m[1], Number(v.toFixed(4)));
            }
        }
    }
    let hasNyFed = false;
    if (nyRes.status === 'fulfilled' && nyRes.value && Array.isArray(nyRes.value.refRates)) {
        for (const r of nyRes.value.refRates) {
            if (r.effectiveDate && (r.targetRateTo != null || r.percentRate != null)) {
                const topVal = r.targetRateTo != null ? Number(r.targetRateTo) : Number(r.percentRate);
                if (!isNaN(topVal)) {
                    usMap.set(r.effectiveDate, Number(topVal.toFixed(4)));
                    hasNyFed = true;
                }
            }
        }
    }
    if (usMap.size > 0) {
        history.US = [...usMap.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([date, value]) => ({ date, dateStr: date.replace(/-/g, ''), value }));
        sources.rateUS = hasNyFed ? 'NYFed + FRED' : 'FRED DFEDTARU';
    }

    // BIS WS_CBPOL 백업 파싱
    const bisRates = { JP: [], KR: [] };
    if (bisRateRes.status === 'fulfilled' && typeof bisRateRes.value === 'string') {
        for (const line of bisRateRes.value.split(/\r?\n/)) {
            const m = line.match(/^D,(JP|KR),(?:.*?,)?(\d{4}-\d{2}-\d{2}),(-?\d+(?:\.\d+)?)/);
            if (m) {
                const v = parseFloat(m[3]);
                if (!isNaN(v)) bisRates[m[1]].push({ date: m[2], dateStr: m[2].replace(/-/g, ''), value: v });
            }
        }
        bisRates.JP.sort((a, b) => a.date.localeCompare(b.date));
        bisRates.KR.sort((a, b) => a.date.localeCompare(b.date));
    }

    // 2) 일본 기준금리: 1순위 BOJ 공식 일별 통계, 2순위 BIS
    if (bojCallRes.status === 'fulfilled' && typeof bojCallRes.value === 'string') {
        const bojSeries = prParseBojCallHtml(bojCallRes.value, startStr);
        if (bojSeries.length > 0) {
            history.JP = bojSeries;
            sources.rateJP = 'BOJ Official';
        }
    }
    if (history.JP.length === 0 && bisRates.JP.length > 0) {
        history.JP = bisRates.JP;
        sources.rateJP = 'BIS WS_CBPOL';
    }

    // 3) 한국 기준금리: 1순위 한국은행 공식 이력, 2순위 BIS, + 메인 페이지 당일 보정
    if (bokHistRes.status === 'fulfilled' && typeof bokHistRes.value === 'string') {
        const bokSeries = prParseBokHistoryHtml(bokHistRes.value, startStr, todayKstStr);
        if (bokSeries.length > 0) {
            history.KR = bokSeries;
            sources.rateKR = 'BOK Official';
        }
    }
    if (history.KR.length === 0 && bisRates.KR.length > 0) {
        history.KR = bisRates.KR;
        sources.rateKR = 'BIS WS_CBPOL';
    }
    if (bokMainRes.status === 'fulfilled' && typeof bokMainRes.value === 'string') {
        const bokMatch = bokMainRes.value.match(/기준금리<\/strong>\s*<span[^>]*>\s*<span[^>]*>\s*<em>([0-9.]+)<\/em>/i);
        if (bokMatch) {
            const liveKr = parseFloat(bokMatch[1]);
            if (!isNaN(liveKr)) {
                const lastPt = history.KR[history.KR.length - 1];
                if (!lastPt || Math.abs(lastPt.value - liveKr) > 1e-6 || lastPt.date < todayKstStr) {
                    if (lastPt && lastPt.date === todayKstStr) lastPt.value = liveKr;
                    else history.KR.push({ date: todayKstStr, dateStr: todayKstStr.replace(/-/g, ''), value: liveKr });
                }
                if (!sources.rateKR) sources.rateKR = 'BOK Live';
            }
        }
    }

    const rateLabels = { US: '미국 기준금리', JP: '일본 기준금리', KR: '한국 기준금리' };
    ['US', 'JP', 'KR'].forEach(c => {
        const sum = summarizeSeries(history[c]);
        if (sum) {
            rates[c] = {
                label: rateLabels[c],
                valText: `${sum.latest.value.toFixed(2)}%`,
                rawVal: sum.latest.value,
                chgVal: sum.momDiff,
                changeNum: sum.momDiff,
                effectiveDate: sum.latest.date
            };
        }
    });

    // 4) 한·미·일 CPI (YoY %): 1순위 OECD DF_G20_PRICES, 2순위 BIS, + 미국 FRED CPIAUCNS 보강
    const cpiMap = { US: {}, JP: {}, KR: {} };
    if (bisCpiRes.status === 'fulfilled' && typeof bisCpiRes.value === 'string') {
        for (const line of bisCpiRes.value.split(/\r?\n/)) {
            const m = line.match(/^M,(US|JP|KR),771,(\d{4}-\d{2}),(-?\d+(?:\.\d+)?)/);
            if (m) {
                const v = parseFloat(m[3]);
                if (!isNaN(v)) cpiMap[m[1]][m[2]] = Number(v.toFixed(2));
            }
        }
    }
    if (oecdCpiRes.status === 'fulfilled' && typeof oecdCpiRes.value === 'string') {
        const oecdParsed = prParseOecdCpiXml(oecdCpiRes.value);
        ['US', 'JP', 'KR'].forEach(c => {
            const entries = Object.entries(oecdParsed[c]);
            if (entries.length > 0) {
                for (const [ym, v] of entries) cpiMap[c][ym] = v;
                sources[`cpi${c}`] = 'OECD G20 CPI';
            }
        });
    }
    if (fredCpiRes.status === 'fulfilled' && typeof fredCpiRes.value === 'string') {
        const idxByMonth = {};
        for (const line of fredCpiRes.value.split(/\r?\n/)) {
            const m = line.match(/^(\d{4}-\d{2})-\d{2},([0-9.]+)/);
            if (m) idxByMonth[m[1]] = parseFloat(m[2]);
        }
        for (const ym of Object.keys(idxByMonth).sort()) {
            const [y, mo] = ym.split('-');
            const prevYm = `${Number(y) - 1}-${mo}`;
            if (idxByMonth[prevYm] > 0) {
                const yoy = Number((((idxByMonth[ym] / idxByMonth[prevYm]) - 1) * 100).toFixed(2));
                if (cpiMap.US[ym] == null) cpiMap.US[ym] = yoy;
            }
        }
        if (Object.keys(cpiMap.US).length > 0) {
            sources.cpiUS = sources.cpiUS ? `${sources.cpiUS} + FRED` : 'FRED CPIAUCNS';
        }
    }

    const cpiLabels = { US: '미국 CPI', JP: '일본 CPI', KR: '한국 CPI' };
    ['US', 'JP', 'KR'].forEach(c => {
        const months = Object.keys(cpiMap[c]).filter(ym => ym >= cpiStartMonth).sort();
        cpiHistory[c] = months.map(ym => ({
            month: ym,
            date: `${ym}-01`,
            dateStr: `${ym.replace(/-/g, '')}01`,
            value: cpiMap[c][ym]
        }));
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

    // 5) 한국 국채 30년 (네이버 증권 KR30YT=RR 실시간 + 5년 시계열)
    let kr30y = null;
    let kr30yHistory = [];
    if (naverKr30yChartRes.status === 'fulfilled' && Array.isArray(naverKr30yChartRes.value?.result?.priceInfos)) {
        kr30yHistory = naverKr30yChartRes.value.result.priceInfos
            .filter(p => p.localDate && p.closePrice != null && !isNaN(Number(p.closePrice)))
            .map(p => {
                const ds = String(p.localDate).slice(0, 8);
                const cVal = Number(p.closePrice);
                return {
                    date: `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`,
                    dateStr: ds,
                    value: cVal,
                    open: p.openPrice != null ? Number(p.openPrice) : cVal,
                    high: p.highPrice != null ? Number(p.highPrice) : cVal,
                    low: p.lowPrice != null ? Number(p.lowPrice) : cVal,
                    close: cVal
                };
            })
            .sort((a, b) => a.dateStr.localeCompare(b.dateStr));
    }
    if (naverKr30yQuoteRes.status === 'fulfilled' && naverKr30yQuoteRes.value && naverKr30yQuoteRes.value.closePrice != null) {
        const q = naverKr30yQuoteRes.value;
        const rawVal = parseFloat(String(q.closePrice).replace(/,/g, ''));
        const chgVal = parseFloat(String(q.fluctuations || '0').replace(/[,+]/g, ''));
        const pctVal = parseFloat(String(q.fluctuationsRatio || '0').replace(/[,%+]/g, ''));
        if (!isNaN(rawVal) && rawVal > 0) {
            const effDate = q.localTradedAt ? String(q.localTradedAt).slice(0, 10) : todayKstStr;
            const effDateStr = effDate.replace(/-/g, '');
            kr30y = {
                label: '한국 국채 30년',
                valText: `${rawVal.toFixed(2)}%`,
                rawVal,
                chgVal: isNaN(chgVal) ? 0 : chgVal,
                changeNum: isNaN(chgVal) ? 0 : chgVal,
                pctVal: isNaN(pctVal) ? 0 : pctVal,
                effectiveDate: effDate
            };
            sources.kr30y = 'Naver KR30YT=RR';
            const lastPt = kr30yHistory[kr30yHistory.length - 1];
            if (!lastPt || lastPt.dateStr < effDateStr) {
                kr30yHistory.push({ date: effDate, dateStr: effDateStr, value: rawVal, open: rawVal, high: rawVal, low: rawVal, close: rawVal });
            } else if (lastPt.dateStr === effDateStr) {
                lastPt.value = rawVal;
                lastPt.close = rawVal;
            }
        }
    }

    if (prLastGoodData) {
        ['US', 'JP', 'KR'].forEach(c => {
            if (!rates[c] && prLastGoodData.rates?.[c]) {
                rates[c] = prLastGoodData.rates[c];
                history[c] = prLastGoodData.history?.[c] || [];
            }
            if (!cpi[c] && prLastGoodData.cpi?.[c]) {
                cpi[c] = prLastGoodData.cpi[c];
                cpiHistory[c] = prLastGoodData.cpiHistory?.[c] || [];
            }
        });
        if (!kr30y && prLastGoodData.kr30y) {
            kr30y = prLastGoodData.kr30y;
            kr30yHistory = prLastGoodData.kr30yHistory || [];
        }
    }

    const payload = { ok: true, updatedAt: new Date().toISOString(), sources, rates, history, cpi, cpiHistory, kr30y, kr30yHistory };
    if (['US', 'JP', 'KR'].every(c => !!rates[c] && !!cpi[c])) {
        prLastGoodData = payload;
        prMemoryCache = { data: payload, expiresAt: Date.now() + 30 * 60 * 1000 };
    }
    return payload;
}

async function handlePolicyRatesApi() {
    try {
        const data = await fetchPolicyRatesData();
        return new Response(JSON.stringify(data), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=1800, s-maxage=1800, stale-while-revalidate=3600'
            }
        });
    } catch (err) {
        if (prLastGoodData) {
            return new Response(JSON.stringify(prLastGoodData), {
                status: 200,
                headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' }
            });
        }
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
const CM_NOMINAL_GROWTH_FALLBACK = {"USA":[5,[6.02,6.31,5.75,5.12],[1.51,2.06,1.41,0.9]],"CHN":[4,[6,5.89,4.94,3.85],[null,null,null,null]],"DEU":[3.3,[4.41,3.84,3.4,3.52],[1.26,1.12,0.91,1.06]],"JPN":[4.7,[3.65,3.69,4.39,4.35],[0.26,1.27,0.83,1.24]],"GBR":[5.1,[4.29,3.77,4,4.02],[1.4,0.8,1.45,0.57]],"IND":[8.6,[11.6,10.46,9.44,8.63],[3.05,2.85,2.63,2.59]],"FRA":[2,[1.82,1.93,1.61,2.14],[0.68,0.53,0.06,0.53]],"RUS":[5.9,[null,null,null,null],[null,null,null,null]],"ITA":[2.5,[3.35,2.85,3.16,2.95],[1.11,0.41,0.74,1.05]],"CAN":[4.3,[6.37,7.54,3.25,3.29],[0.39,3.56,1.46,0.85]],"BRA":[8.1,[6.07,7.16,7.36,8.04],[0.82,1.4,2.37,1.36]],"ESP":[5.8,[5.87,5.51,5.98,6.44],[1.69,0.73,0.55,2.79]],"KOR":[4.2,[29.43,26.18,17.18,6.54],[3.88,9.16,10.51,3.28]],"AUS":[3.7,[5.33,4.8,5.29,6.19],[2.14,0.75,0.36,1.99]],"MEX":[5.2,[6.76,6.19,3.54,4.4],[null,3.21,1.28,1.23]],"TUR":[41.3,[33,36.24,36.66,40.76],[6.33,10.58,5.51,7.21]],"NLD":[5.2,[5.48,5.14,4.26,4.83],[1.42,1.83,0.84,1.29]],"CHE":[1.6,[2.62,1.95,0.33,0.79],[0.04,1.63,0.82,0.12]],"POL":[6.6,[6.25,6.19,6.76,6.39],[1.63,1.51,1.11,1.87]],"BEL":[3.6,[4.33,3.87,3.59,3.75],[1.4,1.12,1.1,0.65]],"IRL":[13.5,[9.75,1.41,-12.75,-1.53],[4.71,11.45,-5.57,-0.41]],"SWE":[2.8,[4.82,4.55,3.73,4.32],[1.18,1.81,0.23,1.52]],"ISR":[5.1,[9.65,8.78,4.88,6.7],[3.37,4.25,0.1,1.65]],"AUT":[3.8,[2.85,2.85,2.76,3.85],[0.98,0.76,0.34,0.75]],"NOR":[2.5,[null,8.11,0.37,-1.53],[null,3.93,5.47,-1.57]],"DNK":[4.6,[3.67,4.01,2.21,1.51],[1.37,1.88,-0.18,0.56]],"COL":[8.2,[6.14,10.43,6.38,5.03],[0.35,3.42,2.53,-0.25]],"ZAF":[3.9,[4.36,5.56,8.76,5.83],[0.91,-1.25,2.63,2.04]],"CZE":[6.2,[4.52,4.42,5,6.8],[1.44,1.24,0.01,1.76]],"CHL":[9.4,[5.26,7.7,10.4,9.67],[-0.49,0.38,3.53,1.78]],"PRT":[5.9,[6.28,6.23,6.57,6.02],[2.02,1.26,1.49,1.38]],"FIN":[1.7,[3.14,3.97,3.42,2.21],[0.15,0.5,1.56,0.9]],"GRC":[4.9,[6.77,6.3,4.73,4.74],[1.6,2.24,1.45,1.32]],"NZL":[4.1,[4.4,4.1,3.71,4.12],[1.32,0.38,0.96,1.68]],"HUN":[6.8,[3.46,3.81,8.08,5.6],[1.13,-0.78,2.65,0.44]],"SVK":[5,[4.98,5.19,6.7,5.75],[1.17,0.84,1.52,1.36]],"CRI":[4,[1.04,1.99,2.62,3.39],[0.38,0.11,0.12,0.43]],"LUX":[3.9,[8.03,9.23,5.12,6.38],[2.76,2.59,0.49,1.98]],"LTU":[6.7,[9.65,9.55,7.31,6.76],[1.82,3.66,2.08,1.77]],"SVN":[4.6,[7.33,8.28,6.46,6.69],[1.04,3.18,0.65,2.29]],"LVA":[5.8,[5.54,8.04,5.8,9.08],[-0.85,4.4,-1.33,3.34]],"EST":[4.4,[7.18,5.6,6.1,4.78],[1.67,1.66,2.2,1.47]],"ISL":[8.2,[3,4.84,10.11,5.31],[-2.41,-1.64,7.86,-0.52]]};
const CM_ALL_LIST = CM_COUNTRY_FALLBACK.map(r => r[0]).join('+');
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

function cmParseOecdNominalLevelsXml(xml) {
    const map = {};
    const seriesRegex = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = seriesRegex.exec(xml)) !== null) {
        const block = sm[1];
        const areaMatch = block.match(/id="REF_AREA"\s+value="([A-Z0-9_]+)"/);
        const adjMatch = block.match(/id="ADJUSTMENT"\s+value="([A-Z0-9_]+)"/);
        if (!areaMatch) continue;
        const area = areaMatch[1];
        if (!CM_CODES_SET.has(area)) continue;
        const adj = adjMatch ? adjMatch[1] : '';
        if (!map[area]) map[area] = {};
        if (!map[area][adj]) map[area][adj] = {};
        const obsRegex = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = obsRegex.exec(block)) !== null) {
            const periodM = om[1].match(/id="TIME_PERIOD"\s+value="(\d{4}-Q[1-4])"/);
            const valM = om[1].match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/);
            if (periodM && valM) {
                const v = parseFloat(valM[1]);
                if (!isNaN(v)) map[area][adj][periodM[1]] = v;
            }
        }
    }
    return map;
}

function cmPrevQuarter(q) {
    const [y, qn] = q.split('-Q').map(Number);
    return qn === 1 ? `${y - 1}-Q4` : `${y}-Q${qn - 1}`;
}

function cmPrevYearQuarter(q) {
    const [y, qn] = q.split('-Q').map(Number);
    return `${y - 1}-Q${qn}`;
}

async function fetchCountryMacroData() {
    if (cmMemoryCache.data && Date.now() < cmMemoryCache.expiresAt) {
        return cmMemoryCache.data;
    }

    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const nowYear = new Date().getFullYear();
    const targetAnnualYear = nowYear - 1;
    const startQuarterPeriod = `${nowYear - 2}-Q1`;

    // 1차 배치(6개 동시 연결 준수): World Bank Data360 (IMF_WEO 3종 + WB_WDI 3종)
    const [d360GdpRes, d360GrowthRes, d360DebtRes, wbGniRes, wbRealGdpRes, wbNomLcuRes] = await Promise.allSettled([
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=IMF_WEO&INDICATOR=IMF_WEO_NGDPD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=IMF_WEO&INDICATOR=IMF_WEO_NGDP_RPCH&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=IMF_WEO&INDICATOR=IMF_WEO_GGXWDG_NGDP&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_KD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_CN&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null)
    ]);

    const parseD360ImfMap = (res, scaleDiv = 1) => {
        if (res.status !== 'fulfilled' || !Array.isArray(res.value?.value)) return null;
        const map = {};
        for (const r of res.value.value) {
            const c = r.REF_AREA;
            const y = String(r.TIME_PERIOD || '');
            const v = Number(r.OBS_VALUE);
            if (!CM_CODES_SET.has(c) || !y || isNaN(v)) continue;
            if (!map[c]) map[c] = {};
            map[c][y] = v / scaleDiv;
        }
        return Object.keys(map).length > 30 ? map : null;
    };

    let imfGdp = parseD360ImfMap(d360GdpRes, 1e9);
    let imfGrowth = parseD360ImfMap(d360GrowthRes, 1);
    let imfDebt = parseD360ImfMap(d360DebtRes, 1);

    // 2차 배치: OECD QNA + (Data360 IMF 실패 시에만) IMF DataMapper 폴백
    const [oecdQnaRes, fbImfGdpRes, fbImfGrowthRes, fbImfDebtRes] = await Promise.allSettled([
        cmFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD,/Q..${CM_OECD_LIST}...B1GQ......G1+GY.?startPeriod=${startQuarterPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null),
        !imfGdp ? cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDPD', { headers: { ...ua, Accept: 'application/json' } }, 5500).then(r => r.ok ? r.json() : null) : Promise.resolve(null),
        !imfGrowth ? cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH', { headers: { ...ua, Accept: 'application/json' } }, 5500).then(r => r.ok ? r.json() : null) : Promise.resolve(null),
        !imfDebt ? cmFetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP', { headers: { ...ua, Accept: 'application/json' } }, 5500).then(r => r.ok ? r.json() : null) : Promise.resolve(null)
    ]);

    if (!imfGdp && fbImfGdpRes.status === 'fulfilled') imfGdp = fbImfGdpRes.value?.values?.NGDPD || null;
    if (!imfGrowth && fbImfGrowthRes.status === 'fulfilled') imfGrowth = fbImfGrowthRes.value?.values?.NGDP_RPCH || null;
    if (!imfDebt && fbImfDebtRes.status === 'fulfilled') imfDebt = fbImfDebtRes.value?.values?.GGXWDG_NGDP || null;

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

    let nomQnaXml = null;
    try {
        await new Promise(r => setTimeout(r, 350));
        const nomRes = await cmFetchWithTimeout(
            `https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA,/Q.Y+N.${CM_ALL_LIST}.S1.S1.B1GQ._Z._Z._Z.XDC.V.N.T0102?startPeriod=${nowYear - 2}-Q3`,
            { headers: ua },
            9000
        );
        if (nomRes.ok) nomQnaXml = await nomRes.text();
    } catch (_) {
        nomQnaXml = null;
    }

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

    const wbNomLcuByYear = {};
    if (wbNomLcuRes.status === 'fulfilled' && Array.isArray(wbNomLcuRes.value?.value)) {
        for (const r of wbNomLcuRes.value.value) {
            const c = r.REF_AREA;
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (CM_CODES_SET.has(c) && !isNaN(v) && v > 0) {
                if (!wbNomLcuByYear[c]) wbNomLcuByYear[c] = {};
                wbNomLcuByYear[c][y] = v;
            }
        }
    }
    const wbNomAnnualGrowthMap = {};
    for (const c of CM_CODES_SET) {
        const m = wbNomLcuByYear[c];
        if (!m) continue;
        for (const y of [targetAnnualYear, targetAnnualYear - 1]) {
            if (m[y] > 0 && m[y - 1] > 0) {
                wbNomAnnualGrowthMap[c] = { year: y, value: Number((((m[y] / m[y - 1]) - 1) * 100).toFixed(1)) };
                break;
            }
        }
    }

    const parsedOecd = (oecdQnaRes.status === 'fulfilled' && typeof oecdQnaRes.value === 'string') ? cmParseOecdDualXml(oecdQnaRes.value) : { GY: {}, G1: {} };
    const parsedG20 = typeof g20Xml === 'string' ? cmParseOecdDualXml(g20Xml) : { GY: {}, G1: {} };
    const nomLevelsLive = typeof nomQnaXml === 'string' ? cmParseOecdNominalLevelsXml(nomQnaXml) : {};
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

        const fbNom = CM_NOMINAL_GROWTH_FALLBACK[code] || [null, [], []];
        const fbNomYoyMap = {};
        const fbNomQoqMap = {};
        CM_FALLBACK_QUARTERS.forEach((q, idx) => {
            fbNomYoyMap[q] = fbNom[1]?.[idx] ?? null;
            fbNomQoqMap[q] = fbNom[2]?.[idx] ?? null;
        });

        const nomAnnualPicked = wbNomAnnualGrowthMap[code] || null;
        const ySeries = nomLevelsLive[code]?.Y || {};
        const nSeries = nomLevelsLive[code]?.N || {};

        const qYoyMap = {};
        const qQoqMap = {};
        const qNomYoyMap = {};
        const qNomQoqMap = {};
        for (const q of quarters) {
            const liveYoy = qYoyLive[code]?.[q];
            qYoyMap[q] = liveYoy != null ? liveYoy : (fbYoyMap[q] !== undefined ? fbYoyMap[q] : null);
            const liveQoq = qQoqLive[code]?.[q];
            qQoqMap[q] = liveQoq != null ? liveQoq : (fbQoqMap[q] !== undefined ? fbQoqMap[q] : null);

            const prevQ = cmPrevQuarter(q);
            const prevYQ = cmPrevYearQuarter(q);
            const liveNomQoq = (ySeries[q] > 0 && ySeries[prevQ] > 0)
                ? Number((((ySeries[q] / ySeries[prevQ]) - 1) * 100).toFixed(2))
                : null;
            const yoySrc = (ySeries[q] > 0 && ySeries[prevYQ] > 0) ? ySeries : nSeries;
            const liveNomYoy = (yoySrc[q] > 0 && yoySrc[prevYQ] > 0)
                ? Number((((yoySrc[q] / yoySrc[prevYQ]) - 1) * 100).toFixed(2))
                : null;
            qNomQoqMap[q] = liveNomQoq != null ? liveNomQoq : (fbNomQoqMap[q] !== undefined ? fbNomQoqMap[q] : null);
            qNomYoyMap[q] = liveNomYoy != null ? liveNomYoy : (fbNomYoyMap[q] !== undefined ? fbNomYoyMap[q] : null);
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
            nominalAnnualGrowth: nomAnnualPicked ? nomAnnualPicked.value : fbNom[0],
            annualYear: growthPicked ? growthPicked.year : CM_FALLBACK_ANNUAL_YEAR,
            quarters: qYoyMap,
            quartersQoq: qQoqMap,
            quartersNominalYoy: qNomYoyMap,
            quartersNominalQoq: qNomQoqMap,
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

// 1-4. 특정 국가 전 기간 연간(1960~최신) + 최대 20년(80분기) 분기 시계열 조회 (/api/country-history?code=USA)
// 분기 시계열은 요청 제한이 없는 FRED 공식 시계열을 1차 소스로 사용하고, 미커버 국가/항목만 OECD SDMX 폴백
const CH_BRICS_SET = new Set(['BRA', 'RUS', 'IND', 'CHN', 'ZAF']);
const CH_FRED_QNA_MAP = {
    USA: { realLevel: 'GDPC1', nomLevel: 'GDP' },
    DEU: { realLevel: 'CLVMNACSCAB1GQDE', nomLevel: 'CPMNACSCAB1GQDE' },
    JPN: { realLevel: 'NGDPRSAXDCJPQ', nomLevel: 'NGDPSAXDCJPQ' },
    GBR: { realLevel: 'NGDPRSAXDCGBQ', nomLevel: 'NGDPSAXDCGBQ' },
    FRA: { realLevel: 'CLVMNACSCAB1GQFR', nomLevel: 'CPMNACSCAB1GQFR' },
    ITA: { realLevel: 'CLVMNACSCAB1GQIT', nomLevel: 'CPMNACSCAB1GQIT' },
    CAN: { realLevel: 'NGDPRSAXDCCAQ', nomLevel: 'NGDPSAXDCCAQ' },
    BRA: { realLevel: 'NGDPRSAXDCBRQ', nomLevel: 'NGDPSAXDCBRQ' },
    ESP: { realLevel: 'CLVMNACSCAB1GQES', nomLevel: 'CPMNACSCAB1GQES' },
    KOR: { realLevel: 'NGDPRSAXDCKRQ', nomLevel: 'NGDPSAXDCKRQ' },
    AUS: { realLevel: 'NGDPRSAXDCAUQ', nomLevel: 'NGDPSAXDCAUQ' },
    MEX: { realLevel: 'NGDPRSAXDCMXQ', nomLevel: 'NGDPSAXDCMXQ', nomNsaLevel: 'NGDPNSAXDCMXQ' },
    TUR: { realLevel: 'NGDPRSAXDCTRQ', realQoq: 'NAEXKP01TRQ657S', nomLevel: 'NGDPSAXDCTRQ' },
    NLD: { realLevel: 'CLVMNACSCAB1GQNL', nomLevel: 'CPMNACSCAB1GQNL' },
    CHE: { realLevel: 'CLVMNACSCAB1GQCH', nomLevel: 'CPMNACSCAB1GQCH' },
    POL: { realLevel: 'CLVMNACSCAB1GQPL', nomLevel: 'CPMNACSCAB1GQPL' },
    BEL: { realLevel: 'CLVMNACSCAB1GQBE', nomLevel: 'CPMNACSCAB1GQBE' },
    SWE: { realLevel: 'CLVMNACSCAB1GQSE', nomLevel: 'CPMNACSCAB1GQSE' },
    AUT: { realLevel: 'CLVMNACSCAB1GQAT', nomLevel: 'CPMNACSCAB1GQAT' },
    NOR: { realLevel: 'CLVMNACSCAB1GQNO', nomLevel: 'CPMNACSCAB1GQNO' },
    DNK: { realLevel: 'CLVMNACSCAB1GQDK', nomLevel: 'CPMNACSCAB1GQDK' },
    ZAF: { realLevel: 'NGDPRSAXDCZAQ', nomLevel: 'NGDPSAXDCZAQ' },
    CZE: { realLevel: 'CLVMNACSCAB1GQCZ', nomLevel: 'CPMNACSCAB1GQCZ' },
    PRT: { realLevel: 'CLVMNACSCAB1GQPT', nomLevel: 'CPMNACSCAB1GQPT' },
    FIN: { realLevel: 'CLVMNACSCAB1GQFI', nomLevel: 'CPMNACSCAB1GQFI' },
    HUN: { realLevel: 'CLVMNACSCAB1GQHU', nomLevel: 'CPMNACSCAB1GQHU' },
    LUX: { realLevel: 'CLVMNACSCAB1GQLU', nomLevel: 'CPMNACSCAB1GQLU' },
    LTU: { realLevel: 'CLVMNACSCAB1GQLT', nomLevel: 'CPMNACSCAB1GQLT' },
    SVN: { realLevel: 'CLVMNACSCAB1GQSI', nomLevel: 'CPMNACSCAB1GQSI' },
    LVA: { realLevel: 'CLVMNACSCAB1GQLV', nomLevel: 'CPMNACSCAB1GQLV' },
    EST: { realLevel: 'CLVMNACSCAB1GQEE', nomLevel: 'CPMNACSCAB1GQEE' },
    IND: { realQoq: 'NAEXKP01INQ657S', realNsaLevel: 'NGDPRNSAXDCINQ', nomNsaLevel: 'NGDPNSAXDCINQ' },
    RUS: { realNsaLevel: 'NGDPRNSAXDCRUQ', nomNsaLevel: 'NGDPNSAXDCRUQ' },
    IRL: { realQoq: 'NAEXKP01IEQ657S' },
    ISR: { realQoq: 'NAEXKP01ILQ657S' },
    CHL: { realQoq: 'NAEXKP01CLQ657S' },
    GRC: { realQoq: 'NAEXKP01GRQ657S' },
    NZL: { realQoq: 'NAEXKP01NZQ657S' },
    SVK: { realQoq: 'NAEXKP01SKQ657S' },
    ISL: { realQoq: 'NAEXKP01ISQ657S' },
    CHN: { nomNsaLevel: 'CHNGDPNQDSMEI' }
};
const chHistoryCache = new Map();

function chDateToQuarter(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!m) return null;
    const q = Math.floor((Number(m[2]) - 1) / 3) + 1;
    return (q >= 1 && q <= 4) ? `${Number(m[1])}-Q${q}` : null;
}

async function chFetchFredQuarterMap(seriesId, ua, cosd) {
    if (!seriesId) return null;
    try {
        const qs = cosd ? `&cosd=${encodeURIComponent(cosd)}` : '';
        const res = await cmFetchWithTimeout(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}${qs}`, { headers: { ...ua, Accept: 'text/csv' } }, 8000);
        if (!res.ok) return null;
        const text = await res.text();
        if (!text.startsWith('observation_date')) return null;
        const out = {};
        const lines = text.trim().split('\n');
        for (let i = 1; i < lines.length; i++) {
            const parts = lines[i].trim().split(',');
            if (parts.length < 2) continue;
            const val = parseFloat(parts[1]);
            if (isNaN(val)) continue;
            const q = chDateToQuarter(parts[0]);
            if (q) out[q] = val;
        }
        return Object.keys(out).length > 0 ? out : null;
    } catch (_) {
        return null;
    }
}

async function chFetchImfWeoBundle(code, ua, minAnnualYear, maxAnnualYear) {
    // 1순위: World Bank Data360 IMF_WEO 단일 멀티지표 요청 (IMF 공식 최신판 100% 동일, 표와 단일 소스 일치, Cloudflare Workers 차단 없음)
    const result = { gdpNominal: [], annualRealGrowth: [], debtToGdp: [] };
    try {
        const url = `https://data360api.worldbank.org/data360/data?DATABASE_ID=IMF_WEO&INDICATOR=IMF_WEO_NGDPD,IMF_WEO_NGDP_RPCH,IMF_WEO_GGXWDG_NGDP&REF_AREA=${encodeURIComponent(code)}&timePeriodFrom=${minAnnualYear}&timePeriodTo=${maxAnnualYear}`;
        const res = await cmFetchWithTimeout(url, { headers: { ...ua, Accept: 'application/json' } }, 8500);
        if (res.ok) {
            const json = await res.json();
            const maps = { gdpNominal: new Map(), annualRealGrowth: new Map(), debtToGdp: new Map() };
            for (const row of (json?.value || [])) {
                const y = Number(row.TIME_PERIOD);
                const v = Number(row.OBS_VALUE);
                if (isNaN(y) || isNaN(v) || row.OBS_VALUE === '' || row.OBS_VALUE == null || y < minAnnualYear || y > maxAnnualYear) continue;
                if (row.INDICATOR === 'IMF_WEO_NGDPD') {
                    maps.gdpNominal.set(y, Number((v / 1e9).toFixed(1)));
                } else if (row.INDICATOR === 'IMF_WEO_NGDP_RPCH') {
                    maps.annualRealGrowth.set(y, Number(v.toFixed(2)));
                } else if (row.INDICATOR === 'IMF_WEO_GGXWDG_NGDP') {
                    maps.debtToGdp.set(y, Number(v.toFixed(1)));
                }
            }
            for (const k of Object.keys(maps)) {
                if (maps[k].size > 0) {
                    result[k] = [...maps[k].entries()].sort((a, b) => a[0] - b[0]).map(([year, value]) => ({ year, value }));
                }
            }
        }
    } catch (_) {}

    const missing = [
        ['gdpNominal', 'NGDPD', 1],
        ['annualRealGrowth', 'NGDP_RPCH', 2],
        ['debtToGdp', 'GGXWDG_NGDP', 1]
    ].filter(([k]) => result[k].length === 0);

    if (missing.length > 0) {
        const resArr = await Promise.allSettled(
            missing.map(([, ind]) =>
                cmFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/${ind}/${code}`, { headers: { ...ua, Accept: 'application/json' } }, 5000)
                    .then(r => r.ok ? r.json() : null)
            )
        );
        missing.forEach(([k, ind, decimals], idx) => {
            const r = resArr[idx];
            if (r.status !== 'fulfilled') return;
            const obj = r.value?.values?.[ind]?.[code];
            if (!obj) return;
            result[k] = Object.entries(obj)
                .map(([y, v]) => ({ year: Number(y), value: Number(v) }))
                .filter(p => !isNaN(p.year) && !isNaN(p.value) && p.year >= minAnnualYear && p.year <= maxAnnualYear)
                .sort((a, b) => a.year - b.year)
                .map(p => ({ year: p.year, value: Number(p.value.toFixed(decimals)) }));
        });
    }
    return result;
}

function chBuildGrowthFromLevels(saMap, nsaMap) {
    const qoq = {};
    const yoy = {};
    for (const p of Object.keys(saMap || {}).sort()) {
        const pq = cmPrevQuarter(p);
        const pyq = cmPrevYearQuarter(p);
        if (saMap[p] > 0 && saMap[pq] > 0) qoq[p] = Number((((saMap[p] / saMap[pq]) - 1) * 100).toFixed(2));
        if (saMap[p] > 0 && saMap[pyq] > 0) yoy[p] = Number((((saMap[p] / saMap[pyq]) - 1) * 100).toFixed(2));
    }
    for (const p of Object.keys(nsaMap || {}).sort()) {
        if (yoy[p] != null) continue;
        const pyq = cmPrevYearQuarter(p);
        if (nsaMap[p] > 0 && nsaMap[pyq] > 0) yoy[p] = Number((((nsaMap[p] / nsaMap[pyq]) - 1) * 100).toFixed(2));
    }
    return { qoq, yoy };
}

function chCompoundYoyFromQoq(qoqMap) {
    const yoy = {};
    for (const p of Object.keys(qoqMap || {}).sort()) {
        const p1 = cmPrevQuarter(p), p2 = cmPrevQuarter(p1), p3 = cmPrevQuarter(p2);
        if (qoqMap[p] != null && qoqMap[p1] != null && qoqMap[p2] != null && qoqMap[p3] != null) {
            const factor = (1 + qoqMap[p] / 100) * (1 + qoqMap[p1] / 100) * (1 + qoqMap[p2] / 100) * (1 + qoqMap[p3] / 100);
            yoy[p] = Number(((factor - 1) * 100).toFixed(2));
        }
    }
    return yoy;
}

const CH_ISO2_MAP = {
    USA:'US',CHN:'CN',DEU:'DE',JPN:'JP',GBR:'GB',IND:'IN',FRA:'FR',RUS:'RU',ITA:'IT',CAN:'CA',
    BRA:'BR',ESP:'ES',KOR:'KR',AUS:'AU',MEX:'MX',TUR:'TR',NLD:'NL',CHE:'CH',POL:'PL',BEL:'BE',
    IRL:'IE',SWE:'SE',ISR:'IL',AUT:'AT',NOR:'NO',DNK:'DK',COL:'CO',ZAF:'ZA',CZE:'CZ',CHL:'CL',
    PRT:'PT',FIN:'FI',GRC:'GR',NZL:'NZ',HUN:'HU',SVK:'SK',CRI:'CR',LUX:'LU',LTU:'LT',SVN:'SI',
    LVA:'LV',EST:'EE',ISL:'IS'
};

async function chFetchDbnomicsIfsQuarterly(code, ua) {
    const iso2 = CH_ISO2_MAP[code];
    const out = { realSa: {}, realNsa: {}, nomSa: {}, nomNsa: {} };
    if (!iso2) return out;
    try {
        const seriesIds = [
            `IMF/IFS/Q.${iso2}.NGDP_R_SA_XDC`,
            `IMF/IFS/Q.${iso2}.NGDP_R_NSA_XDC`,
            `IMF/IFS/Q.${iso2}.NGDP_SA_XDC`,
            `IMF/IFS/Q.${iso2}.NGDP_NSA_XDC`
        ].join(',');
        const res = await cmFetchWithTimeout(`https://api.db.nomics.world/v22/series?observations=1&series_ids=${encodeURIComponent(seriesIds)}`, { headers: { ...ua, Accept: 'application/json' } }, 7500);
        if (!res.ok) return out;
        const json = await res.json();
        for (const doc of (json?.series?.docs || [])) {
            const sc = String(doc.series_code || '');
            const bucket = sc.endsWith('.NGDP_R_SA_XDC') ? out.realSa
                : sc.endsWith('.NGDP_R_NSA_XDC') ? out.realNsa
                : sc.endsWith('.NGDP_SA_XDC') ? out.nomSa
                : sc.endsWith('.NGDP_NSA_XDC') ? out.nomNsa : null;
            if (!bucket) continue;
            const periods = doc.period || [];
            const values = doc.value || [];
            for (let i = 0; i < periods.length; i++) {
                const p = periods[i];
                const v = Number(values[i]);
                if (/^\d{4}-Q[1-4]$/.test(p) && !isNaN(v) && values[i] !== 'NA' && values[i] != null && v > 0) {
                    bucket[p] = v;
                }
            }
        }
    } catch (_) {}
    return out;
}

async function fetchCountryHistoryData(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!CM_CODES_SET.has(code)) {
        throw new Error(`지원하지 않는 국가 코드입니다: ${code}`);
    }
    const cached = chHistoryCache.get(code);
    if (cached && Date.now() < cached.expiresAt) return cached.data;

    const nowYear = new Date().getFullYear();
    const maxAnnualYear = nowYear - 1;
    const minAnnualYear = 1960;
    const wbFromYear = 1959;
    const qStartPeriod = `${nowYear - 21}-Q1`;
    const fredCosd = `${nowYear - 22}-01-01`;
    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const fredCfg = CH_FRED_QNA_MAP[code] || {};
    const oecdDf = CH_BRICS_SET.has(code)
        ? 'DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_G20'
        : 'DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD';

    // Cloudflare Workers 동시 연결 제한(6개) 준수: 1차 배치 단 4개(Data360 IMF_WEO 1 + Data360 WB_WDI 1 + FRED 분기 2)
    const [
        imfBundleRes,
        wbBundleRes,
        fredRealLvlRes,
        fredNomLvlRes
    ] = await Promise.allSettled([
        chFetchImfWeoBundle(code, ua, minAnnualYear, maxAnnualYear),
        cmFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD,WB_WDI_NY_GDP_MKTP_KD,WB_WDI_NY_GDP_MKTP_CN&REF_AREA=${encodeURIComponent(code)}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }, 8500).then(r => r.ok ? r.json() : null),
        chFetchFredQuarterMap(fredCfg.realLevel || fredCfg.realQoq || fredCfg.realNsaLevel, ua, fredCosd),
        chFetchFredQuarterMap(fredCfg.nomLevel || fredCfg.nomNsaLevel, ua, fredCosd)
    ]);

    const primaryRealVal = fredRealLvlRes.status === 'fulfilled' ? fredRealLvlRes.value : null;
    const primaryNomVal = fredNomLvlRes.status === 'fulfilled' ? fredNomLvlRes.value : null;

    // 1차 FRED가 비었거나 차단된 경우 2차 배치에서 OECD SDMX 즉시 폴백
    const needOecdReal = !primaryRealVal;
    const needOecdNom = !primaryNomVal;
    const needExtraRealNsa = !!primaryRealVal && !!fredCfg.realNsaLevel && (fredCfg.realLevel || fredCfg.realQoq);
    const needExtraRealQoq = !!primaryRealVal && !!fredCfg.realQoq && !!fredCfg.realLevel;
    const needExtraNomNsa = !!primaryNomVal && !!fredCfg.nomNsaLevel && !!fredCfg.nomLevel;

    const [
        fredExtraRealNsaRes,
        fredExtraRealQoqRes,
        fredExtraNomNsaRes,
        oecdRealQRes,
        oecdNomQRes
    ] = await Promise.allSettled([
        needExtraRealNsa ? chFetchFredQuarterMap(fredCfg.realNsaLevel, ua, fredCosd) : Promise.resolve(null),
        needExtraRealQoq ? chFetchFredQuarterMap(fredCfg.realQoq, ua, fredCosd) : Promise.resolve(null),
        needExtraNomNsa ? chFetchFredQuarterMap(fredCfg.nomNsaLevel, ua, fredCosd) : Promise.resolve(null),
        needOecdReal
            ? cmFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,${oecdDf},/Q..${code}...B1GQ......G1+GY.?startPeriod=${qStartPeriod}`, { headers: ua }, 8500).then(r => r.ok ? r.text() : null)
            : Promise.resolve(null),
        needOecdNom
            ? cmFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA,/Q.Y+N.${code}.S1.S1.B1GQ._Z._Z._Z.XDC.V.N.T0102?startPeriod=${qStartPeriod}`, { headers: ua }, 8500).then(r => r.ok ? r.text() : null)
            : Promise.resolve(null)
    ]);

    const imfBundle = imfBundleRes.status === 'fulfilled' ? imfBundleRes.value : { gdpNominal: [], annualRealGrowth: [], debtToGdp: [] };
    const gdpNominal = imfBundle.gdpNominal || [];
    const annualRealGrowth = imfBundle.annualRealGrowth || [];
    const debtToGdp = imfBundle.debtToGdp || [];

    const gniMap = new Map();
    const realGdpMap = new Map();
    const lcu = {};
    if (wbBundleRes.status === 'fulfilled' && Array.isArray(wbBundleRes.value?.value)) {
        for (const r of wbBundleRes.value.value) {
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (isNaN(y) || isNaN(v) || r.OBS_VALUE === '' || r.OBS_VALUE == null) continue;
            if (r.INDICATOR === 'WB_WDI_NY_GNP_PCAP_CD' && y >= minAnnualYear && y <= maxAnnualYear) {
                gniMap.set(y, Math.round(v));
            } else if (r.INDICATOR === 'WB_WDI_NY_GDP_MKTP_KD' && y >= minAnnualYear && y <= maxAnnualYear) {
                realGdpMap.set(y, Number((v / 1e9).toFixed(1)));
            } else if (r.INDICATOR === 'WB_WDI_NY_GDP_MKTP_CN' && v > 0) {
                lcu[y] = v;
            }
        }
    }
    const gniPerCapita = [...gniMap.entries()].sort((a, b) => a[0] - b[0]).map(([year, value]) => ({ year, value }));
    const gdpReal = [...realGdpMap.entries()].sort((a, b) => a[0] - b[0]).map(([year, value]) => ({ year, value }));

    const annualNominalGrowth = [];
    for (let y = minAnnualYear; y <= maxAnnualYear; y++) {
        if (lcu[y] > 0 && lcu[y - 1] > 0) {
            annualNominalGrowth.push({ year: y, value: Number((((lcu[y] / lcu[y - 1]) - 1) * 100).toFixed(2)) });
        }
    }

    const fredRealLvl = fredCfg.realLevel ? primaryRealVal : null;
    const fredRealQoqRaw = fredCfg.realLevel
        ? (fredExtraRealQoqRes.status === 'fulfilled' ? fredExtraRealQoqRes.value : null)
        : (fredCfg.realQoq ? primaryRealVal : null);
    const fredRealNsa = (fredCfg.realLevel || fredCfg.realQoq)
        ? (fredExtraRealNsaRes.status === 'fulfilled' ? fredExtraRealNsaRes.value : null)
        : (fredCfg.realNsaLevel ? primaryRealVal : null);
    const realFromLevels = chBuildGrowthFromLevels(fredRealLvl, fredRealNsa);
    const realQoqMap = { ...realFromLevels.qoq };
    const realYoyMap = { ...realFromLevels.yoy };

    if (fredRealQoqRaw) {
        for (const [p, v] of Object.entries(fredRealQoqRaw)) {
            realQoqMap[p] = Number(v.toFixed(2));
        }
        if (Object.keys(realYoyMap).length === 0) {
            Object.assign(realYoyMap, chCompoundYoyFromQoq(realQoqMap));
        }
    }
    if (oecdRealQRes.status === 'fulfilled' && typeof oecdRealQRes.value === 'string') {
        const parsed = cmParseOecdDualXml(oecdRealQRes.value);
        for (const [p, v] of Object.entries(parsed.G1[code] || {})) if (realQoqMap[p] == null) realQoqMap[p] = v;
        for (const [p, v] of Object.entries(parsed.GY[code] || {})) if (realYoyMap[p] == null) realYoyMap[p] = v;
    }

    const fredNomLvl = fredCfg.nomLevel ? primaryNomVal : null;
    const fredNomNsa = fredCfg.nomLevel
        ? (fredExtraNomNsaRes.status === 'fulfilled' ? fredExtraNomNsaRes.value : null)
        : (fredCfg.nomNsaLevel ? primaryNomVal : null);
    const nomFromLevels = chBuildGrowthFromLevels(fredNomLvl, fredNomNsa);
    const nomQoqMap = { ...nomFromLevels.qoq };
    const nomYoyMap = { ...nomFromLevels.yoy };

    if (oecdNomQRes.status === 'fulfilled' && typeof oecdNomQRes.value === 'string') {
        const nomLevelsAll = cmParseOecdNominalLevelsXml(oecdNomQRes.value);
        const oecdNom = chBuildGrowthFromLevels(nomLevelsAll[code]?.Y || {}, nomLevelsAll[code]?.N || {});
        for (const [p, v] of Object.entries(oecdNom.qoq)) if (nomQoqMap[p] == null) nomQoqMap[p] = v;
        for (const [p, v] of Object.entries(oecdNom.yoy)) if (nomYoyMap[p] == null) nomYoyMap[p] = v;
    }

    // 3차 무중단 폴백: FRED·OECD 둘 다 실패한 경우 DBnomics IMF IFS로 보강
    const missingReal = Object.keys(realQoqMap).length === 0 && Object.keys(realYoyMap).length === 0;
    const missingNom = Object.keys(nomQoqMap).length === 0 && Object.keys(nomYoyMap).length === 0;
    if (missingReal || missingNom) {
        const ifs = await chFetchDbnomicsIfsQuarterly(code, ua);
        if (missingReal) {
            const g = chBuildGrowthFromLevels(ifs.realSa, ifs.realNsa);
            Object.assign(realQoqMap, g.qoq);
            Object.assign(realYoyMap, g.yoy);
        }
        if (missingNom) {
            const g = chBuildGrowthFromLevels(ifs.nomSa, ifs.nomNsa);
            Object.assign(nomQoqMap, g.qoq);
            Object.assign(nomYoyMap, g.yoy);
        }
    }

    const mapQuarterObj = (obj) => Object.entries(obj || {})
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(-80)
        .map(([period, value]) => ({ period, value }));

    const quarterlyRealQoq = mapQuarterObj(realQoqMap);
    const quarterlyRealYoy = mapQuarterObj(realYoyMap);
    const quarterlyNominalQoq = mapQuarterObj(nomQoqMap);
    const quarterlyNominalYoy = mapQuarterObj(nomYoyMap);
    const hasQuarterly = quarterlyRealQoq.length > 0 || quarterlyRealYoy.length > 0 || quarterlyNominalQoq.length > 0 || quarterlyNominalYoy.length > 0;

    const payload = {
        ok: true,
        code,
        updatedAt: new Date().toISOString(),
        hasQuarterly,
        series: {
            gdpNominal,
            gdpReal,
            annualRealGrowth,
            annualNominalGrowth,
            gniPerCapita,
            debtToGdp,
            quarterlyRealQoq,
            quarterlyRealYoy,
            quarterlyNominalQoq,
            quarterlyNominalYoy
        }
    };

    if (gdpNominal.length > 0 || debtToGdp.length > 0 || gniPerCapita.length > 0) {
        const ttl = hasQuarterly ? 24 * 60 * 60 * 1000 : 60 * 1000;
        chHistoryCache.set(code, { data: payload, expiresAt: Date.now() + ttl });
    }
    return payload;
}

async function handleCountryHistoryApi(request) {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    if (!code) {
        return new Response(JSON.stringify({ ok: false, error: 'code 파라미터가 필요합니다.' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
    try {
        const data = await fetchCountryHistoryData(code);
        const cacheHeader = data.hasQuarterly
            ? 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400'
            : 'public, max-age=60';
        return new Response(JSON.stringify(data), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': cacheHeader
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || '국가 시계열 조회 오류' }), {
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

        // 1-4. /api/country-history 요청 처리 (국가별 전 기간 연간 + 최대 20년 분기 시계열)
        if (url.pathname === '/api/country-history') {
            return handleCountryHistoryApi(request);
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

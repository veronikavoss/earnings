// Cloudflare Pages Functions - /api/policy-rates
// 한·미·일 중앙은행 기준금리 & CPI(소비자물가 YoY) 무중단 멀티소스 & 5년 시계열 파서
// 기준금리: US(NYFed EFFR + FRED DFEDTARU), JP(BOJ 공식 일별 통계 + BIS 백업), KR(한국은행 공식 이력 + 메인 + BIS 백업)
// CPI(YoY): OECD DF_G20_PRICES(US+JP+KR 5년치) + FRED CPIAUCNS(US 보강) + BIS WS_LONG_CPI(백업)

let policyRatesCache = { data: null, expiresAt: 0 };
let lastGoodPolicyData = null;
const POLICY_CACHE_TTL_MS = 30 * 60 * 1000;

async function prFetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function mapBojCallToPolicy(rawVal) {
    if (rawVal < 0) return -0.10;
    if (rawVal < 0.15) return 0.05;
    return Number((Math.round(rawVal * 4) / 4).toFixed(2));
}

function parseBokHistoryHtml(html, startStr, todayStr) {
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

    // startStr ~ todayStr 구간을 3일 간격 + 변경일 전날/당일 + 오늘 날짜로 계단형 시계열 생성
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

function parseBojCallHtml(html, startStr) {
    const map = new Map();
    const re = /<tr[^>]*>\s*<t[dh][^>]*>\s*(\d{4})\/(\d{2})\/(\d{2})\s*<\/t[dh]>\s*<t[dh][^>]*>\s*(-?\d+(?:\.\d+)?)\s*<\/t[dh]>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        const date = `${m[1]}-${m[2]}-${m[3]}`;
        if (date < startStr) continue;
        const raw = parseFloat(m[4]);
        if (!isNaN(raw)) {
            map.set(date, mapBojCallToPolicy(raw));
        }
    }
    return [...map.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, value]) => ({ date, dateStr: date.replace(/-/g, ''), value }));
}

function parseOecdCpiXml(xml) {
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

export async function fetchPolicyRatesData() {
    if (policyRatesCache.data && Date.now() < policyRatesCache.expiresAt) {
        return policyRatesCache.data;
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

    const summarizeSeries = (series) => {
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
    };

    // 1) 미국 기준금리: 1순위 NYFed EFFR, 2순위 FRED DFEDTARU 병합/폴백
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

    // BIS WS_CBPOL 백업 파싱 (복구 시 활용)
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

    // 2) 일본 기준금리: 1순위 BOJ 공식 일별 통계(정책금리 매핑), 2순위 BIS WS_CBPOL
    if (bojCallRes.status === 'fulfilled' && typeof bojCallRes.value === 'string') {
        const bojSeries = parseBojCallHtml(bojCallRes.value, startStr);
        if (bojSeries.length > 0) {
            history.JP = bojSeries;
            sources.rateJP = 'BOJ Official';
        }
    }
    if (history.JP.length === 0 && bisRates.JP.length > 0) {
        history.JP = bisRates.JP;
        sources.rateJP = 'BIS WS_CBPOL';
    }

    // 3) 한국 기준금리: 1순위 한국은행 공식 이력 페이지, 2순위 BIS WS_CBPOL, + 메인 페이지 당일 보정
    if (bokHistRes.status === 'fulfilled' && typeof bokHistRes.value === 'string') {
        const bokSeries = parseBokHistoryHtml(bokHistRes.value, startStr, todayKstStr);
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

    // 기준금리 요약 생성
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

    // 4) 한·미·일 CPI (YoY %): 1순위 OECD DF_G20_PRICES, 2순위 BIS WS_LONG_CPI, + 미국 FRED CPIAUCNS 보강
    const cpiMap = { US: {}, JP: {}, KR: {} };

    // BIS 먼저 반영(백업), OECD가 있으면 최신/우선 덮어쓰기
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
        const oecdParsed = parseOecdCpiXml(oecdCpiRes.value);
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
        const months = Object.keys(idxByMonth).sort();
        for (const ym of months) {
            const [y, mo] = ym.split('-');
            const prevYm = `${Number(y) - 1}-${mo}`;
            if (idxByMonth[prevYm] > 0) {
                const yoy = Number((((idxByMonth[ym] / idxByMonth[prevYm]) - 1) * 100).toFixed(2));
                // OECD/BIS에 빠진 월(예: 2026-10)이나 더 최신 월 보강
                if (cpiMap.US[ym] == null) {
                    cpiMap.US[ym] = yoy;
                }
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

    // 일시 장애 시 최후 정상 데이터(lastGoodPolicyData)에서 누락 국가 자동 복원
    if (lastGoodPolicyData) {
        ['US', 'JP', 'KR'].forEach(c => {
            if (!rates[c] && lastGoodPolicyData.rates?.[c]) {
                rates[c] = lastGoodPolicyData.rates[c];
                history[c] = lastGoodPolicyData.history?.[c] || [];
            }
            if (!cpi[c] && lastGoodPolicyData.cpi?.[c]) {
                cpi[c] = lastGoodPolicyData.cpi[c];
                cpiHistory[c] = lastGoodPolicyData.cpiHistory?.[c] || [];
            }
        });
        if (!kr30y && lastGoodPolicyData.kr30y) {
            kr30y = lastGoodPolicyData.kr30y;
            kr30yHistory = lastGoodPolicyData.kr30yHistory || [];
        }
    }

    const payload = {
        ok: true,
        updatedAt: new Date().toISOString(),
        sources,
        rates,
        history,
        cpi,
        cpiHistory,
        kr30y,
        kr30yHistory
    };

    const completeRates = ['US', 'JP', 'KR'].every(c => !!rates[c]);
    const completeCpi = ['US', 'JP', 'KR'].every(c => !!cpi[c]);
    if (completeRates && completeCpi) {
        lastGoodPolicyData = payload;
        policyRatesCache = { data: payload, expiresAt: Date.now() + POLICY_CACHE_TTL_MS };
    }
    return payload;
}

export async function onRequest(context) {
    const { request } = context;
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
        if (lastGoodPolicyData) {
            return new Response(JSON.stringify(lastGoodPolicyData), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Access-Control-Allow-Origin': '*',
                    'Cache-Control': 'public, max-age=300'
                }
            });
        }
        return new Response(JSON.stringify({ ok: false, error: err.message || '기준금리/CPI 조회 오류' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
}

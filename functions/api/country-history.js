// Cloudflare Pages Functions - /api/country-history?code=USA
// 특정 국가의 전 기간 연간(1960~최신, 최대 66년) 및 최대 20년(80분기) 분기 성장률 시계열 조회 API

const VALID_COUNTRY_CODES = new Set([
    'USA','CHN','DEU','JPN','GBR','IND','FRA','RUS','ITA','CAN','BRA','ESP','KOR','AUS','MEX',
    'TUR','NLD','CHE','POL','BEL','IRL','SWE','ISR','AUT','NOR','DNK','COL','ZAF','CZE','CHL',
    'PRT','FIN','GRC','NZL','HUN','SVK','CRI','LUX','LTU','SVN','LVA','EST','ISL'
]);
const BRICS_SET = new Set(['BRA', 'RUS', 'IND', 'CHN', 'ZAF']);
const historyCache = new Map();
const HISTORY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function chFetchWithTimeout(url, options = {}, timeoutMs = 8500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function chPrevQuarter(q) {
    const [y, qn] = q.split('-Q').map(Number);
    return qn === 1 ? `${y - 1}-Q4` : `${y}-Q${qn - 1}`;
}

function chPrevYearQuarter(q) {
    const [y, qn] = q.split('-Q').map(Number);
    return `${y - 1}-Q${qn}`;
}

function chParseOecdDual(xml) {
    const res = { GY: {}, G1: {} };
    const sRe = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = sRe.exec(xml)) !== null) {
        const b = sm[1];
        const tr = b.match(/id="TRANSFORMATION"\s+value="(G1|GY)"/)?.[1];
        if (!tr) continue;
        const adj = b.match(/id="ADJUSTMENT"\s+value="([A-Z0-9_]+)"/)?.[1] || '';
        const oRe = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = oRe.exec(b)) !== null) {
            const p = om[1].match(/id="TIME_PERIOD"\s+value="(\d{4}-Q[1-4])"/)?.[1];
            const v = om[1].match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/)?.[1];
            if (p && v != null) {
                const num = Number(parseFloat(v).toFixed(2));
                if (res[tr][p] == null || adj === 'Y') res[tr][p] = num;
            }
        }
    }
    return res;
}

function chParseOecdNomLevels(xml) {
    const res = { Y: {}, N: {} };
    const sRe = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = sRe.exec(xml)) !== null) {
        const b = sm[1];
        const adj = b.match(/id="ADJUSTMENT"\s+value="([YN])"/)?.[1];
        if (!adj) continue;
        const oRe = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = oRe.exec(b)) !== null) {
            const p = om[1].match(/id="TIME_PERIOD"\s+value="(\d{4}-Q[1-4])"/)?.[1];
            const v = om[1].match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/)?.[1];
            if (p && v != null) {
                const num = parseFloat(v);
                if (!isNaN(num)) res[adj][p] = num;
            }
        }
    }
    return res;
}

export async function fetchCountryHistoryData(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!VALID_COUNTRY_CODES.has(code)) {
        throw new Error(`지원하지 않는 국가 코드입니다: ${code}`);
    }

    const cached = historyCache.get(code);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.data;
    }

    const nowYear = new Date().getFullYear();
    const maxAnnualYear = nowYear - 1;
    const minAnnualYear = 1960; // 원본 API 전 기간 (IMF 1980~, World Bank 1960~)
    const wbFromYear = 1959;
    const qStartPeriod = `${nowYear - 21}-Q1`; // 최대 20년(80분기) + 전년비/전기비 계산용 버퍼 1년
    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const oecdDf = BRICS_SET.has(code)
        ? 'DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_G20'
        : 'DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD';

    const [
        imfGdpRes,
        imfGrowthRes,
        imfDebtRes,
        wbGniRes,
        wbRealGdpRes,
        wbNomLcuRes,
        oecdRealQRes,
        oecdNomQRes
    ] = await Promise.allSettled([
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/NGDPD/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_KD&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_CN&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,${oecdDf},/Q..${code}...B1GQ......G1+GY.?startPeriod=${qStartPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null),
        chFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA,/Q.Y+N.${code}.S1.S1.B1GQ._Z._Z._Z.XDC.V.N.T0102?startPeriod=${qStartPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null)
    ]);

    const extractImf = (res, key, decimals = 1) => {
        if (res.status !== 'fulfilled') return [];
        const obj = res.value?.values?.[key]?.[code];
        if (!obj) return [];
        return Object.entries(obj)
            .map(([y, v]) => ({ year: Number(y), value: Number(v) }))
            .filter(p => !isNaN(p.year) && !isNaN(p.value) && p.year >= minAnnualYear && p.year <= maxAnnualYear)
            .sort((a, b) => a.year - b.year)
            .map(p => ({ year: p.year, value: Number(p.value.toFixed(decimals)) }));
    };

    const gdpNominal = extractImf(imfGdpRes, 'NGDPD', 1);
    const annualRealGrowth = extractImf(imfGrowthRes, 'NGDP_RPCH', 2);
    const debtToGdp = extractImf(imfDebtRes, 'GGXWDG_NGDP', 1);

    const extractWb = (res, transform) => {
        if (res.status !== 'fulfilled' || !Array.isArray(res.value?.value)) return [];
        const map = new Map();
        for (const r of res.value.value) {
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (!isNaN(y) && !isNaN(v) && y >= minAnnualYear && y <= maxAnnualYear) {
                map.set(y, transform(v));
            }
        }
        return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([year, value]) => ({ year, value }));
    };

    const gniPerCapita = extractWb(wbGniRes, v => Math.round(v));
    const gdpReal = extractWb(wbRealGdpRes, v => Number((v / 1e9).toFixed(1)));

    // 연간 명목 GDP 성장률 (World Bank LCU)
    const annualNominalGrowth = [];
    if (wbNomLcuRes.status === 'fulfilled' && Array.isArray(wbNomLcuRes.value?.value)) {
        const lcu = {};
        for (const r of wbNomLcuRes.value.value) {
            const y = Number(r.TIME_PERIOD);
            const v = Number(r.OBS_VALUE);
            if (!isNaN(y) && !isNaN(v) && v > 0) lcu[y] = v;
        }
        for (let y = minAnnualYear; y <= maxAnnualYear; y++) {
            if (lcu[y] > 0 && lcu[y - 1] > 0) {
                annualNominalGrowth.push({ year: y, value: Number((((lcu[y] / lcu[y - 1]) - 1) * 100).toFixed(2)) });
            }
        }
    }

    // 분기별 실질 성장률 (QoQ, YoY)
    const qRealParsed = (oecdRealQRes.status === 'fulfilled' && typeof oecdRealQRes.value === 'string')
        ? chParseOecdDual(oecdRealQRes.value)
        : { GY: {}, G1: {} };
    const mapQuarterObj = (obj) => Object.entries(obj)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(-80)
        .map(([period, value]) => ({ period, value }));
    const quarterlyRealQoq = mapQuarterObj(qRealParsed.G1);
    const quarterlyRealYoy = mapQuarterObj(qRealParsed.GY);

    // 분기별 명목 성장률 (QoQ, YoY)
    const qNomLevels = (oecdNomQRes.status === 'fulfilled' && typeof oecdNomQRes.value === 'string')
        ? chParseOecdNomLevels(oecdNomQRes.value)
        : { Y: {}, N: {} };
    const allNomPeriods = [...new Set([...Object.keys(qNomLevels.Y), ...Object.keys(qNomLevels.N)])].sort();
    const quarterlyNominalQoq = [];
    const quarterlyNominalYoy = [];
    for (const p of allNomPeriods) {
        const pq = chPrevQuarter(p);
        const pyq = chPrevYearQuarter(p);
        if (qNomLevels.Y[p] > 0 && qNomLevels.Y[pq] > 0) {
            quarterlyNominalQoq.push({ period: p, value: Number((((qNomLevels.Y[p] / qNomLevels.Y[pq]) - 1) * 100).toFixed(2)) });
        }
        const ySrc = (qNomLevels.Y[p] > 0 && qNomLevels.Y[pyq] > 0) ? qNomLevels.Y : qNomLevels.N;
        if (ySrc[p] > 0 && ySrc[pyq] > 0) {
            quarterlyNominalYoy.push({ period: p, value: Number((((ySrc[p] / ySrc[pyq]) - 1) * 100).toFixed(2)) });
        }
    }

    const payload = {
        ok: true,
        code,
        updatedAt: new Date().toISOString(),
        series: {
            gdpNominal,
            gdpReal,
            annualRealGrowth,
            annualNominalGrowth,
            gniPerCapita,
            debtToGdp,
            quarterlyRealQoq,
            quarterlyRealYoy,
            quarterlyNominalQoq: quarterlyNominalQoq.slice(-80),
            quarterlyNominalYoy: quarterlyNominalYoy.slice(-80)
        }
    };

    if (gdpNominal.length > 0 || debtToGdp.length > 0 || gniPerCapita.length > 0) {
        historyCache.set(code, { data: payload, expiresAt: Date.now() + HISTORY_CACHE_TTL_MS });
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

    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    if (!code) {
        return new Response(JSON.stringify({ ok: false, error: 'code 파라미터가 필요합니다. (예: ?code=USA)' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }

    try {
        const data = await fetchCountryHistoryData(code);
        return new Response(JSON.stringify(data), {
            status: 200,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400'
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message || '국가 시계열 조회 오류' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
        });
    }
}

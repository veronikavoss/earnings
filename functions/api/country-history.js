// Cloudflare Pages Functions - /api/country-history?code=USA
// 특정 국가의 전 기간 연간(1960~최신, 최대 66년) 및 최대 20년(80분기) 분기 성장률 시계열 조회 API
// 분기 시계열은 요청 제한이 없는 FRED 공식 시계열을 1차 소스로 사용하고, 미커버 국가/항목만 OECD SDMX 폴백

const VALID_COUNTRY_CODES = new Set([
    'USA','CHN','DEU','JPN','GBR','IND','FRA','RUS','ITA','CAN','BRA','ESP','KOR','AUS','MEX',
    'TUR','NLD','CHE','POL','BEL','IRL','SWE','ISR','AUT','NOR','DNK','COL','ZAF','CZE','CHL',
    'PRT','FIN','GRC','NZL','HUN','SVK','CRI','LUX','LTU','SVN','LVA','EST','ISL'
]);
const BRICS_SET = new Set(['BRA', 'RUS', 'IND', 'CHN', 'ZAF']);

// 국가별 FRED 공식 분기 GDP 시계열 매핑 (OECD/Eurostat/IMF 미러, 429 차단 없음)
const FRED_QNA_MAP = {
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

const historyCache = new Map();
const HISTORY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PARTIAL_CACHE_TTL_MS = 60 * 1000;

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

function chDateToQuarter(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const q = Math.floor((month - 1) / 3) + 1;
    if (q < 1 || q > 4) return null;
    return `${year}-Q${q}`;
}

async function chFetchFredQuarterMap(seriesId, ua) {
    if (!seriesId) return null;
    try {
        const res = await chFetchWithTimeout(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}`, { headers: ua }, 7500);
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

function chBuildGrowthFromLevels(saMap, nsaMap) {
    const qoq = {};
    const yoy = {};
    const saKeys = Object.keys(saMap || {}).sort();
    for (const p of saKeys) {
        const pq = chPrevQuarter(p);
        const pyq = chPrevYearQuarter(p);
        if (saMap[p] > 0 && saMap[pq] > 0) {
            qoq[p] = Number((((saMap[p] / saMap[pq]) - 1) * 100).toFixed(2));
        }
        if (saMap[p] > 0 && saMap[pyq] > 0) {
            yoy[p] = Number((((saMap[p] / saMap[pyq]) - 1) * 100).toFixed(2));
        }
    }
    const nsaKeys = Object.keys(nsaMap || {}).sort();
    for (const p of nsaKeys) {
        if (yoy[p] != null) continue;
        const pyq = chPrevYearQuarter(p);
        if (nsaMap[p] > 0 && nsaMap[pyq] > 0) {
            yoy[p] = Number((((nsaMap[p] / nsaMap[pyq]) - 1) * 100).toFixed(2));
        }
    }
    return { qoq, yoy };
}

function chCompoundYoyFromQoq(qoqMap) {
    const yoy = {};
    const keys = Object.keys(qoqMap || {}).sort();
    for (const p of keys) {
        const p1 = chPrevQuarter(p);
        const p2 = chPrevQuarter(p1);
        const p3 = chPrevQuarter(p2);
        if (qoqMap[p] != null && qoqMap[p1] != null && qoqMap[p2] != null && qoqMap[p3] != null) {
            const factor = (1 + qoqMap[p] / 100) * (1 + qoqMap[p1] / 100) * (1 + qoqMap[p2] / 100) * (1 + qoqMap[p3] / 100);
            yoy[p] = Number(((factor - 1) * 100).toFixed(2));
        }
    }
    return yoy;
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
    const qStartPeriod = `${nowYear - 21}-Q1`; // 최대 20년(80분기) + 계산 버퍼 1년
    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const fredCfg = FRED_QNA_MAP[code] || {};
    const needOecdReal = !fredCfg.realLevel && !fredCfg.realQoq && !fredCfg.realNsaLevel;
    const needOecdNom = !fredCfg.nomLevel && !fredCfg.nomNsaLevel;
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
        fredRealLvlRes,
        fredRealNsaRes,
        fredRealQoqRes,
        fredNomLvlRes,
        fredNomNsaRes,
        oecdRealQRes,
        oecdNomQRes
    ] = await Promise.allSettled([
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/NGDPD/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP/${code}`, { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_KD&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_CN&REF_AREA=${code}&timePeriodFrom=${wbFromYear}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        chFetchFredQuarterMap(fredCfg.realLevel, ua),
        chFetchFredQuarterMap(fredCfg.realNsaLevel, ua),
        chFetchFredQuarterMap(fredCfg.realQoq, ua),
        chFetchFredQuarterMap(fredCfg.nomLevel, ua),
        chFetchFredQuarterMap(fredCfg.nomNsaLevel, ua),
        needOecdReal
            ? chFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,${oecdDf},/Q..${code}...B1GQ......G1+GY.?startPeriod=${qStartPeriod}`, { headers: ua }, 8000).then(r => r.ok ? r.text() : null)
            : Promise.resolve(null),
        needOecdNom
            ? chFetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA,/Q.Y+N.${code}.S1.S1.B1GQ._Z._Z._Z.XDC.V.N.T0102?startPeriod=${qStartPeriod}`, { headers: ua }, 8000).then(r => r.ok ? r.text() : null)
            : Promise.resolve(null)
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

    // 1) 분기별 실질 성장률 (FRED 주 소스 + OECD 폴백)
    const fredRealLvl = fredRealLvlRes.status === 'fulfilled' ? fredRealLvlRes.value : null;
    const fredRealNsa = fredRealNsaRes.status === 'fulfilled' ? fredRealNsaRes.value : null;
    const fredRealQoqRaw = fredRealQoqRes.status === 'fulfilled' ? fredRealQoqRes.value : null;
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
        const parsed = chParseOecdDual(oecdRealQRes.value);
        for (const [p, v] of Object.entries(parsed.G1)) {
            if (realQoqMap[p] == null) realQoqMap[p] = v;
        }
        for (const [p, v] of Object.entries(parsed.GY)) {
            if (realYoyMap[p] == null) realYoyMap[p] = v;
        }
    }

    const mapQuarterObj = (obj) => Object.entries(obj || {})
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(-80)
        .map(([period, value]) => ({ period, value }));

    const quarterlyRealQoq = mapQuarterObj(realQoqMap);
    const quarterlyRealYoy = mapQuarterObj(realYoyMap);

    // 2) 분기별 명목 성장률 (FRED 주 소스 + OECD 폴백)
    const fredNomLvl = fredNomLvlRes.status === 'fulfilled' ? fredNomLvlRes.value : null;
    const fredNomNsa = fredNomNsaRes.status === 'fulfilled' ? fredNomNsaRes.value : null;
    const nomFromLevels = chBuildGrowthFromLevels(fredNomLvl, fredNomNsa);
    const nomQoqMap = { ...nomFromLevels.qoq };
    const nomYoyMap = { ...nomFromLevels.yoy };

    if (oecdNomQRes.status === 'fulfilled' && typeof oecdNomQRes.value === 'string') {
        const qNomLevels = chParseOecdNomLevels(oecdNomQRes.value);
        const oecdNom = chBuildGrowthFromLevels(qNomLevels.Y, qNomLevels.N);
        for (const [p, v] of Object.entries(oecdNom.qoq)) {
            if (nomQoqMap[p] == null) nomQoqMap[p] = v;
        }
        for (const [p, v] of Object.entries(oecdNom.yoy)) {
            if (nomYoyMap[p] == null) nomYoyMap[p] = v;
        }
    }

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
        const ttl = hasQuarterly ? HISTORY_CACHE_TTL_MS : PARTIAL_CACHE_TTL_MS;
        historyCache.set(code, { data: payload, expiresAt: Date.now() + ttl });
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

// Cloudflare Pages Functions - /api/country-macro
// OECD 38개국 + BRICS 5개국(총 43개국) 주요 경제 지표 집계 API
// 실시간 공식 API(IMF DataMapper, World Bank Data360, OECD SDMX G1+GY) + 24시간 캐싱 + 내장 최신 스냅샷 폴백

const FALLBACK_QUARTERS = ["2026-Q3", "2026-Q2", "2026-Q1", "2025-Q4"];
const FALLBACK_ANNUAL_YEAR = 2025;

// [code, name, flag, group, gdpBillions, annualGrowth, yoyArr, qoqArr, gniPerCapita, debtToGdp]
const COUNTRY_MACRO_FALLBACK = [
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

const COUNTRY_CODES_SET = new Set(COUNTRY_MACRO_FALLBACK.map(r => r[0]));
const REAL_GDP_FALLBACK = {"USA":23222.8,"CHN":19401.3,"DEU":3685.9,"JPN":4764.3,"GBR":3364.7,"IND":3694.0,"FRA":2743.2,"RUS":1637.3,"ITA":2045.3,"CAN":1891.7,"BRA":2074.5,"ESP":1469.0,"KOR":1936.6,"AUS":1694.7,"MEX":1353.3,"TUR":1364.0,"NLD":937.2,"CHE":848.6,"POL":681.6,"BEL":539.1,"IRL":572.7,"SWE":583.0,"ISR":431.2,"AUT":424.4,"NOR":470.3,"DNK":373.9,"COL":372.7,"ZAF":369.9,"CZE":228.8,"CHL":296.0,"PRT":246.9,"FIN":253.8,"GRC":228.3,"NZL":220.1,"HUN":159.0,"SVK":108.1,"CRI":80.7,"LUX":71.0,"LTU":57.1,"SVN":56.2,"LVA":31.2,"EST":27.7,"ISL":23.1};
const OECD_CODE_LIST = COUNTRY_MACRO_FALLBACK.filter(r => r[3] === 'OECD').map(r => r[0]).join('+');
const BRICS_CODE_LIST = COUNTRY_MACRO_FALLBACK.filter(r => r[3] === 'BRICS').map(r => r[0]).join('+');

let memoryCache = { data: null, expiresAt: 0 };
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function parseOecdDualXml(xml) {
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
        if (!COUNTRY_CODES_SET.has(area)) continue;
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
                if (result[tr][area][p] == null || adj === 'Y') {
                    result[tr][area][p] = v;
                }
            }
        }
    }
    return result;
}

export async function fetchCountryMacroData() {
    if (memoryCache.data && Date.now() < memoryCache.expiresAt) {
        return memoryCache.data;
    }

    const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; EarningsViewer/1.0)' };
    const nowYear = new Date().getFullYear();
    const targetAnnualYear = nowYear - 1;
    const startQuarterPeriod = `${nowYear - 2}-Q1`;

    const [imfGdpRes, imfGrowthRes, imfDebtRes, wbGniRes, wbRealGdpRes, oecdQnaRes] = await Promise.allSettled([
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDPD', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GDP_MKTP_KD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD,/Q..${OECD_CODE_LIST}...B1GQ......G1+GY.?startPeriod=${startQuarterPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null)
    ]);

    let g20Xml = null;
    try {
        await new Promise(r => setTimeout(r, 350));
        const g20Res = await fetchWithTimeout(
            `https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_G20,/Q..${BRICS_CODE_LIST}...B1GQ......G1+GY.?startPeriod=${startQuarterPeriod}`,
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
            if (COUNTRY_CODES_SET.has(c) && !isNaN(v) && (!wbGniMap[c] || y > wbGniMap[c].year)) {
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
            if (COUNTRY_CODES_SET.has(c) && !isNaN(v) && (!wbRealGdpMap[c] || y > wbRealGdpMap[c].year)) {
                wbRealGdpMap[c] = { year: y, value: Number((v / 1e9).toFixed(1)) };
            }
        }
    }

    const parsedOecd = (oecdQnaRes.status === 'fulfilled' && typeof oecdQnaRes.value === 'string') ? parseOecdDualXml(oecdQnaRes.value) : { GY: {}, G1: {} };
    const parsedG20 = typeof g20Xml === 'string' ? parseOecdDualXml(g20Xml) : { GY: {}, G1: {} };
    const qYoyLive = { ...parsedG20.GY, ...parsedOecd.GY };
    const qQoqLive = { ...parsedG20.G1, ...parsedOecd.G1 };

    const qCounts = {};
    for (const c of Object.keys(qYoyLive)) {
        for (const q of Object.keys(qYoyLive[c])) {
            qCounts[q] = (qCounts[q] || 0) + 1;
        }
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

    const quarters = hasLiveOecdQ ? liveQuarters : FALLBACK_QUARTERS;

    const pickImfYear = (series, preferredYear) => {
        if (!series) return null;
        for (const y of [preferredYear, preferredYear - 1, preferredYear - 2]) {
            const val = series[String(y)];
            if (val != null && !isNaN(Number(val))) {
                return { year: y, value: Number(val) };
            }
        }
        return null;
    };

    let detectedAnnualYear = FALLBACK_ANNUAL_YEAR;
    let detectedGniYear = FALLBACK_ANNUAL_YEAR;
    let detectedRealGdpYear = FALLBACK_ANNUAL_YEAR;

    const countries = COUNTRY_MACRO_FALLBACK.map(fb => {
        const [code, name, flag, group, fbGdp, fbGrowth, fbYoyArr, fbQoqArr, fbGni, fbDebt] = fb;
        const fbYoyMap = {};
        const fbQoqMap = {};
        FALLBACK_QUARTERS.forEach((q, idx) => {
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
            gdpYear: gdpPicked ? gdpPicked.year : FALLBACK_ANNUAL_YEAR,
            realGdpBillions: realGdpPicked ? realGdpPicked.value : (REAL_GDP_FALLBACK[code] ?? null),
            realGdpYear: realGdpPicked ? realGdpPicked.year : FALLBACK_ANNUAL_YEAR,
            annualGrowth: growthPicked ? Number(growthPicked.value.toFixed(1)) : fbGrowth,
            annualYear: growthPicked ? growthPicked.year : FALLBACK_ANNUAL_YEAR,
            quarters: qYoyMap,
            quartersQoq: qQoqMap,
            gniPerCapita: gniPicked ? gniPicked.value : fbGni,
            gniYear: gniPicked ? gniPicked.year : FALLBACK_ANNUAL_YEAR,
            debtToGdp: debtPicked ? Number(debtPicked.value.toFixed(1)) : fbDebt,
            debtYear: debtPicked ? debtPicked.year : FALLBACK_ANNUAL_YEAR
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
        memoryCache = { data: payload, expiresAt: Date.now() + CACHE_TTL_MS };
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

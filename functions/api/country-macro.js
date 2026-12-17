// Cloudflare Pages Functions - /api/country-macro
// OECD 38개국 + BRICS 5개국(총 43개국) 주요 경제 지표 집계 API
// 실시간 공식 API(IMF DataMapper, World Bank Data360, OECD SDMX) + 24시간 캐싱 + 내장 최신 스냅샷 폴백

const FALLBACK_QUARTERS = ["2026-Q3", "2026-Q2", "2026-Q1", "2025-Q4"];
const FALLBACK_ANNUAL_YEAR = 2025;

// [code, name, flag, group, gdpBillions, annualGrowth, [q0,q1,q2,q3], gniPerCapita, debtToGdp]
const COUNTRY_MACRO_FALLBACK = [
    ["USA", "미국", "🇺🇸", "OECD", 30861.3, 2.3, [2.29, 2.19, 2.64, 2.05], 88810, 124.4],
    ["CHN", "중국", "🇨🇳", "BRICS", 19626.2, 5.0, [4.5, 4.3, 5.0, 4.5], 14230, 98.6],
    ["DEU", "독일", "🇩🇪", "OECD", 5115.6, 0.2, [1.14, 0.99, 0.63, 0.34], 60200, 62.7],
    ["JPN", "일본", "🇯🇵", "OECD", 4453.1, 1.2, [1.11, 1.07, 1.07, 0.93], 38340, 204.8],
    ["GBR", "영국", "🇬🇧", "OECD", 4012.2, 1.2, [1.94, 1.37, 0.84, 0.8], 54550, 102.1],
    ["IND", "인도", "🇮🇳", "BRICS", 3909.0, 7.8, [8.08, 8.14, 8.24, 7.74], 2760, 84.3],
    ["FRA", "프랑스", "🇫🇷", "OECD", 3382.6, 0.9, [-0.24, 0.49, 0.73, 1.1], 48630, 115.5],
    ["RUS", "러시아", "🇷🇺", "BRICS", 2572.3, 1.0, [null, null, null, null], 15960, 16.6],
    ["ITA", "이탈리아", "🇮🇹", "OECD", 2550.1, 0.5, [0.95, 1.11, 0.94, 0.94], 42080, 137.1],
    ["CAN", "캐나다", "🇨🇦", "OECD", 2321.2, 1.9, [1.62, 1.4, 0.01, 0.72], 56420, 113.6],
    ["BRA", "브라질", "🇧🇷", "BRICS", 2279.9, 2.3, [1.1, 2.31, 2.28, 2.38], 10550, 93.3],
    ["ESP", "스페인", "🇪🇸", "OECD", 1908.6, 2.6, [2.66, 2.59, 2.6, 2.47], 37120, 100.5],
    ["KOR", "한국", "🇰🇷", "OECD", 1881.7, 1.1, [3.45, 3.76, 3.78, 1.73], 37880, 52.4],
    ["AUS", "호주", "🇦🇺", "OECD", 1840.8, 2.0, [1.91, 1.99, 2.33, 2.53], 64120, 51.9],
    ["MEX", "멕시코", "🇲🇽", "OECD", 1835.0, 0.5, [3.27, 2.1, 0.47, 1.51], 13730, 61.7],
    ["TUR", "튀르키예", "🇹🇷", "OECD", 1602.9, 3.7, [2.19, 2.42, 2.53, 3.22], 16300, 23.7],
    ["NLD", "네덜란드", "🇳🇱", "OECD", 1322.0, 1.6, [2.07, 1.79, 1.44, 1.41], 68530, 44.7],
    ["CHE", "스위스", "🇨🇭", "OECD", 1060.7, 1.6, [2.6, 2.3, 0.62, 1.03], 110330, 40.1],
    ["POL", "폴란드", "🇵🇱", "OECD", 1040.5, 3.7, [3.64, 3.99, 3.59, 3.97], 25520, 59.7],
    ["BEL", "벨기에", "🇧🇪", "OECD", 725.1, 1.0, [0.79, 0.7, 0.82, 1.05], 59500, 107.9],
    ["IRL", "아일랜드", "🇮🇪", "OECD", 680.4, 8.0, [4.94, -0.11, -13.21, -0.08], 87360, 34.8],
    ["SWE", "스웨덴", "🇸🇪", "OECD", 676.5, 1.4, [2.82, 3.2, 2.23, 2.15], 63010, 34.5],
    ["ISR", "이스라엘", "🇮🇱", "OECD", 616.6, 3.5, [6.66, 7.84, 2.76, 4.9], 56180, 67.9],
    ["AUT", "오스트리아", "🇦🇹", "OECD", 580.1, 0.8, [0.41, 0.72, 1.18, 1.11], 60360, 81.4],
    ["NOR", "노르웨이", "🇳🇴", "OECD", 530.1, 1.1, [null, 1.6, 1.91, 1.97], 97310, 54.0],
    ["DNK", "덴마크", "🇩🇰", "OECD", 470.9, 3.5, [3.23, 4.81, 5.69, 3.2], 77190, 27.4],
    ["COL", "콜롬비아", "🇨🇴", "OECD", 457.1, 2.6, [0.49, 3.38, 2.32, 2.04], 7900, 59.9],
    ["ZAF", "남아공", "🇿🇦", "BRICS", 427.1, 1.1, [1.25, 1.13, 1.96, 1.41], 6270, 78.4],
    ["CZE", "체코", "🇨🇿", "OECD", 391.8, 2.6, [1.66, 1.75, 2.09, 2.8], 32960, 44.2],
    ["CHL", "칠레", "🇨🇱", "OECD", 357.4, 2.5, [-2.15, -0.14, 0.3, 1.54], 16960, 41.5],
    ["PRT", "포르투갈", "🇵🇹", "OECD", 346.4, 1.9, [2.45, 2.61, 2.35, 1.88], 29930, 89.7],
    ["FIN", "핀란드", "🇫🇮", "OECD", 318.2, 0.8, [1.51, 1.24, 1.1, 0.69], 55250, 88.4],
    ["GRC", "그리스", "🇬🇷", "OECD", 280.5, 2.1, [2.02, 1.8, 1.89, 2.13], 25360, 146.6],
    ["NZL", "뉴질랜드", "🇳🇿", "OECD", 259.5, 0.3, [null, 2.55, 1.67, 1.58], 46630, 54.7],
    ["HUN", "헝가리", "🇭🇺", "OECD", 247.1, 0.5, [1.45, 1.3, 1.71, 1.05], 23850, 74.6],
    ["SVK", "슬로바키아", "🇸🇰", "OECD", 154.4, 0.8, [0.53, 0.75, 0.93, 0.78], 26410, 61.4],
    ["CRI", "코스타리카", "🇨🇷", "OECD", 102.9, 4.6, [2.0, 2.93, 4.23, 4.48], 17930, 60.4],
    ["LUX", "룩셈부르크", "🇱🇺", "OECD", 101.1, 0.6, [0.92, 2.16, 3.09, 2.75], 95720, 26.5],
    ["LTU", "리투아니아", "🇱🇹", "OECD", 95.1, 2.9, [2.42, 3.94, 2.78, 3.12], 30500, 39.5],
    ["SVN", "슬로베니아", "🇸🇮", "OECD", 80.4, 1.5, [3.38, 4.63, 3.31, 2.28], 35520, 65.1],
    ["LVA", "라트비아", "🇱🇻", "OECD", 48.6, 2.1, [2.62, 3.24, 2.78, 2.79], 24980, 46.9],
    ["EST", "에스토니아", "🇪🇪", "OECD", 47.3, 1.3, [2.87, 1.97, 2.68, 1.62], 32310, 24.0],
    ["ISL", "아이슬란드", "🇮🇸", "OECD", 38.5, 1.1, [-3.25, 1.08, 3.76, 2.05], 89220, 56.7]
];

const COUNTRY_CODES_SET = new Set(COUNTRY_MACRO_FALLBACK.map(r => r[0]));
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

function parseOecdGenericXml(xml) {
    const result = {};
    const seriesRegex = /<generic:Series>([\s\S]*?)<\/generic:Series>/g;
    let sm;
    while ((sm = seriesRegex.exec(xml)) !== null) {
        const block = sm[1];
        const areaMatch = block.match(/id="REF_AREA"\s+value="([A-Z0-9_]+)"/);
        if (!areaMatch) continue;
        const area = areaMatch[1];
        if (!COUNTRY_CODES_SET.has(area)) continue;
        const adjMatch = block.match(/id="ADJUSTMENT"\s+value="([A-Z0-9_]+)"/);
        const adj = adjMatch ? adjMatch[1] : '';
        if (!result[area]) result[area] = {};
        const obsRegex = /<generic:Obs>([\s\S]*?)<\/generic:Obs>/g;
        let om;
        while ((om = obsRegex.exec(block)) !== null) {
            const ob = om[1];
            const periodM = ob.match(/id="TIME_PERIOD"\s+value="(\d{4}-Q[1-4])"/);
            const valM = ob.match(/<generic:ObsValue\s+value="(-?\d+(?:\.\d+)?)"/);
            if (periodM && valM) {
                const p = periodM[1];
                const v = Number(parseFloat(valM[1]).toFixed(2));
                if (result[area][p] == null || adj === 'Y') {
                    result[area][p] = v;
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

    const [imfGdpRes, imfGrowthRes, imfDebtRes, wbGniRes, oecdQnaRes] = await Promise.allSettled([
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDPD', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout('https://www.imf.org/external/datamapper/api/v1/GGXWDG_NGDP', { headers: { ...ua, Accept: 'application/json' } }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout(`https://data360api.worldbank.org/data360/data?DATABASE_ID=WB_WDI&INDICATOR=WB_WDI_NY_GNP_PCAP_CD&timePeriodFrom=${nowYear - 3}&timePeriodTo=${nowYear}`, { headers: ua }).then(r => r.ok ? r.json() : null),
        fetchWithTimeout(`https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_OECD,/Q..${OECD_CODE_LIST}...B1GQ......GY.?startPeriod=${startQuarterPeriod}`, { headers: ua }, 9000).then(r => r.ok ? r.text() : null)
    ]);

    // OECD 429 방지를 위해 BRICS(G20) 분기 요청은 짧게 간격을 두고 순차 실행
    let g20Xml = null;
    try {
        await new Promise(r => setTimeout(r, 350));
        const g20Res = await fetchWithTimeout(
            `https://sdmx.oecd.org/public/rest/data/OECD.SDD.NAD,DSD_NAMAIN1@DF_QNA_EXPENDITURE_GROWTH_G20,/Q..${BRICS_CODE_LIST}...B1GQ......GY.?startPeriod=${startQuarterPeriod}`,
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

    const qOecd = (oecdQnaRes.status === 'fulfilled' && typeof oecdQnaRes.value === 'string') ? parseOecdGenericXml(oecdQnaRes.value) : {};
    const qG20 = typeof g20Xml === 'string' ? parseOecdGenericXml(g20Xml) : {};
    const qLive = { ...qG20, ...qOecd };

    // 실시간 분기 데이터에서 최근 4개 공통 분기 추출 (최소 15개국 이상 데이터가 존재하는 분기)
    const qCounts = {};
    for (const c of Object.keys(qLive)) {
        for (const q of Object.keys(qLive[c])) {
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
    const hasLiveOecdQ = Object.keys(qOecd).length >= 20 && liveQuarters.length === 4;
    const hasLiveBricsQ = Object.keys(qG20).length >= 2;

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

    const countries = COUNTRY_MACRO_FALLBACK.map(fb => {
        const [code, name, flag, group, fbGdp, fbGrowth, fbQArr, fbGni, fbDebt] = fb;
        const fbQMap = {};
        FALLBACK_QUARTERS.forEach((q, idx) => { fbQMap[q] = fbQArr[idx]; });

        const gdpPicked = hasLiveGdp ? pickImfYear(imfGdp[code], targetAnnualYear) : null;
        const growthPicked = hasLiveGrowth ? pickImfYear(imfGrowth[code], targetAnnualYear) : null;
        const debtPicked = hasLiveDebt ? pickImfYear(imfDebt[code], targetAnnualYear) : null;
        const gniPicked = wbGniMap[code] || null;

        if (code === 'USA') {
            if (gdpPicked?.year) detectedAnnualYear = gdpPicked.year;
            if (gniPicked?.year) detectedGniYear = gniPicked.year;
        }

        const qMap = {};
        for (const q of quarters) {
            const liveVal = qLive[code]?.[q];
            if (liveVal != null) {
                qMap[q] = liveVal;
            } else if (fbQMap[q] !== undefined) {
                qMap[q] = fbQMap[q];
            } else {
                qMap[q] = null;
            }
        }

        return {
            code,
            name,
            flag,
            group,
            gdpBillions: gdpPicked ? Number(gdpPicked.value.toFixed(1)) : fbGdp,
            gdpYear: gdpPicked ? gdpPicked.year : FALLBACK_ANNUAL_YEAR,
            annualGrowth: growthPicked ? Number(growthPicked.value.toFixed(1)) : fbGrowth,
            annualYear: growthPicked ? growthPicked.year : FALLBACK_ANNUAL_YEAR,
            quarters: qMap,
            gniPerCapita: gniPicked ? gniPicked.value : fbGni,
            gniYear: gniPicked ? gniPicked.year : FALLBACK_ANNUAL_YEAR,
            debtToGdp: debtPicked ? Number(debtPicked.value.toFixed(1)) : fbDebt,
            debtYear: debtPicked ? debtPicked.year : FALLBACK_ANNUAL_YEAR
        };
    });

    countries.sort((a, b) => (b.gdpBillions || 0) - (a.gdpBillions || 0));

    const liveCount = [hasLiveGdp, hasLiveGrowth, hasLiveDebt, hasLiveGni, hasLiveOecdQ, hasLiveBricsQ].filter(Boolean).length;
    const sourceMode = liveCount === 6 ? 'live' : (liveCount > 0 ? 'hybrid' : 'snapshot');

    const payload = {
        ok: true,
        updatedAt: new Date().toISOString(),
        sourceMode,
        annualYear: detectedAnnualYear,
        gniYear: detectedGniYear,
        quarters,
        sources: {
            gdp: `IMF WEO (${detectedAnnualYear})`,
            annualGrowth: `IMF WEO (${detectedAnnualYear})`,
            quarterly: 'OECD QNA (YoY)',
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

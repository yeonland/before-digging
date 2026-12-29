// 시·군·구 문화유산 담당 부서 전화번호(data/department-phones.json)를 국가유산포털에서 새로 만듦
// - 결과 화면 "문의처"의 바로 전화 버튼에 씀
// - 시·도 지정 유산의 안내 페이지마다 "상세문의: 충청남도 천안시 문화관광과 041-521-5168"처럼 지자체 담당 부서가 적혀 있음
//   국가유산청 목록 API로 시·군·구마다 유산을 찾고, 안내 페이지 몇 개를 읽어 가장 많이 나온 번호를 씀
// - 접속이 자주 끊겨서 다시 시도함. 이번에 번호를 못 읽은 시·군·구는 전에 받은 번호를 그대로 둠
// - fixed: true인 줄은 지자체 홈페이지 등에서 따로 찾은 번호라 덮어쓰지 않음 (바뀌면 손으로 고침)
// 사용: node scripts/update-department-phones.mjs            → 전체
//       node scripts/update-department-phones.mjs --missing  → 번호가 없는 시·군·구만
import { readFile, writeFile } from 'node:fs/promises';

const LIST_URL = 'https://www.khs.go.kr/cha/SearchKindOpenapiList.do';
const PAGE_URL = 'https://heritage.go.kr/DATA1/heritage/hub_img/html/cul_';
const SOURCE = '국가유산청 국가유산포털';
const OUTPUT_FILE = new URL('../data/department-phones.json', import.meta.url);
const DEPARTMENTS_FILE = new URL('../data/departments.json', import.meta.url);

const KINDS = ['31', '23', '21', '24']; // 문화유산자료, 시·도 기념물, 시·도 유형문화유산, 시·도 민속문화유산
const LIST_SIZE = 100;
const PAGES_ENOUGH = 3; // 시·군·구마다 번호를 이만큼 읽으면 그만 읽음
const PAGES_MAX = 8;
const CONCURRENCY = 3;  // 상대 서버에 부담을 주지 않게 적게

// 목록 API의 시·도 코드 → 이름(departments.json과 같은 이름), 지역번호 (번호가 엉뚱한 페이지를 거름)
const REGIONS = {
    11: ['서울특별시', ['02']],
    21: ['부산광역시', ['051']],
    22: ['대구광역시', ['053', '054']],
    23: ['인천광역시', ['032']],
    24: ['전남광주통합특별시', ['062', '061']],
    25: ['대전광역시', ['042']],
    26: ['울산광역시', ['052']],
    45: ['세종특별자치시', ['044']],
    31: ['경기도', ['031', '032', '02']],
    32: ['강원특별자치도', ['033']],
    33: ['충청북도', ['043']],
    34: ['충청남도', ['041']],
    35: ['전북특별자치도', ['063']],
    36: ['전남광주통합특별시', ['061', '062']],
    37: ['경상북도', ['054', '053']],
    38: ['경상남도', ['055']],
    50: ['제주특별자치도', ['064']]
};

// 시·도와 지역번호가 다른 곳 (포털에는 계룡시가 041로 잘못 적혀 있어, 그대로 걸면 엉뚱한 곳으로 연결됨)
const AREA_CODES = { '충청남도 계룡시': ['042'] };

async function getText(url) {
    for (let attempt = 1; ; attempt++) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (response.status === 404) return null;
            if (!response.ok) throw new Error(`응답 ${response.status}`);
            const buffer = await response.arrayBuffer();
            try {
                return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
            } catch {
                return new TextDecoder('euc-kr').decode(buffer);
            }
        } catch (error) {
            if (attempt >= 6) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
        }
    }
}

// 한 번에 몇 개씩만 처리
async function runAll(items, work) {
    const queue = [...items];
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (queue.length > 0) await work(queue.shift());
    }));
}

const field = (item, name) =>
    ((item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();

// 1. 시·군·구마다 유산 번호 모으기
const heritages = new Map(); // "충청남도 천안시" → { region, ids }
let listFailures = 0;

async function readList(region, kind, page) {
    const xml = await getText(`${LIST_URL}?ccbaKdcd=${kind}&ccbaCtcd=${region}&pageUnit=${LIST_SIZE}&pageIndex=${page}`);
    for (const [, item] of (xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const [sido] = REGIONS[region];
        const sigungu = field(item, 'ccsiName').split(/\s+/)[0]; // 일반구가 있는 시는 시까지만
        const id = field(item, 'ccbaCpno');
        if (field(item, 'ccbaCncl') === 'Y' || !/^\d+$/.test(id)) continue; // 지정 해제된 유산은 뺌
        const isSejong = sido.startsWith('세종');
        if (!isSejong && !/(시|군|구)$/.test(sigungu)) continue;
        const key = isSejong ? sido : `${sido} ${sigungu}`;
        if (!heritages.has(key)) heritages.set(key, { region, ids: [] });
        heritages.get(key).ids.push(id);
    }
    return Number(field(xml || '', 'totalCnt')) || 0;
}

const safeList = (...args) => readList(...args).catch((error) => {
    listFailures++;
    console.warn(`목록을 받지 못함 (시·도 ${args[0]}, 종류 ${args[1]}, ${args[2]}쪽): ${error.message}`);
    return 0;
});

const restPages = [];
await runAll(Object.keys(REGIONS).flatMap((region) => KINDS.map((kind) => [region, kind])), async ([region, kind]) => {
    const total = await safeList(region, kind, 1);
    for (let page = 2; page <= Math.ceil(total / LIST_SIZE); page++) restPages.push([region, kind, page]);
});
await runAll(restPages, (args) => safeList(...args));

if (heritages.size < 100) {
    throw new Error(`유산 목록에 시·군·구가 ${heritages.size}곳뿐이에요. 접속이 막혔거나 자료 형식이 바뀌었는지 확인하세요.`);
}

// 2. 안내 페이지의 "상세문의"에서 부서와 번호 읽기
function parseContact(html, key, region) {
    const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&(nbsp|emsp|ensp);/g, ' ').replace(/\s+/g, ' ');
    const match = text.match(/상 ?세 ?문 ?의 ?:? ?([^:]{2,60}?) ?☎? ?\(?(0\d{1,2})[-). ]{1,2}(\d{3,4})[-. ](\d{4})/);
    if (!match || !(AREA_CODES[key] || REGIONS[region][1]).includes(match[2])) return null;
    // 시·도 부서나 다른 시·군·구 번호는 뺌
    const words = match[1].replace(/[(),]/g, ' ').trim().split(/\s+/);
    const name = key.split(' ').pop();
    // 제주는 시가 아니라 도의 세계유산본부가 맡음
    if (key.startsWith('제주') && words[1] === '세계유산본부') {
        return { department: `${words[0]} ${words[1]} ${words[words.length - 1]}`, phone: `${match[2]}-${match[3]}-${match[4]}` };
    }
    const index = words.findIndex((word) => word === name || word === `${name}청` || (name.startsWith('세종') && word.startsWith('세종')));
    const department = index < 0 ? '' : words.slice(index + 1).join(' ');
    if (!/[가-힣](과|팀|실|관|소|단|담당관)$/.test(department)) return null;
    return { department, phone: `${match[2]}-${match[3]}-${match[4]}` };
}

// 앞쪽에 몰리지 않게 고르게 뽑은 순서
function spread(ids) {
    const count = Math.min(PAGES_MAX, ids.length);
    return Array.from({ length: count }, (_, i) => ids[Math.floor((i * ids.length) / count)]);
}

// 가장 많이 나온 번호. 지금 있는 부서(departments.json)와 이름이 같은 번호가 있으면 그중에서 고름
function pickContact(contacts, current) {
    const matching = contacts.filter((item) => current.includes(item.department.split(' ').pop()));
    const pool = matching.length > 0 ? matching : contacts;
    const count = (item) => pool.filter((other) => other.phone === item.phone).length;
    return [...pool].sort((a, b) => count(b) - count(a))[0];
}

const previous = await readFile(OUTPUT_FILE, 'utf8').then(JSON.parse).catch(() => ({ districts: {} }));
const departments = JSON.parse(await readFile(DEPARTMENTS_FILE, 'utf8')).districts;
const result = { ...previous.districts };
const onlyMissing = process.argv.includes('--missing');
const targets = [...heritages].filter(([key]) => !result[key]?.some((row) => row.fixed) && (!onlyMissing || !result[key]));
let readCount = 0;
let pageFailures = 0;

await runAll(targets, async ([key, { region, ids }]) => {
    const contacts = [];
    for (const id of spread(ids.sort())) {
        const html = await getText(`${PAGE_URL}${id}.html`).catch(() => {
            pageFailures++;
            return null;
        });
        const contact = html && parseContact(html, key, region);
        if (contact) contacts.push(contact);
        if (contacts.length >= PAGES_ENOUGH) break;
    }
    if (contacts.length === 0) return;
    const current = (departments[key]?.departments || []).map((path) => path.split(' ').pop());
    result[key] = [{ ...pickContact(contacts, current), source: SOURCE }];
    readCount++;
});

const districts = Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b, 'ko')));
console.log(`대상 ${targets.length}곳 중 ${readCount}곳의 번호를 읽음, 전체 ${Object.keys(districts).length}곳 (받지 못한 목록 ${listFailures}쪽, 안내 페이지 ${pageFailures}쪽)`);
if (!onlyMissing && readCount < targets.length / 3) {
    throw new Error('번호를 읽은 곳이 너무 적어요. 접속이 막혔거나 페이지 형식이 바뀌었는지 확인하세요.');
}

// 번호가 그대로면 파일을 건드리지 않음
const output = JSON.stringify({ districts }, null, 1) + '\n';
if (output === JSON.stringify(previous, null, 1) + '\n') console.log('담당 부서 전화번호가 바뀌지 않았어요.');
else await writeFile(OUTPUT_FILE, output);

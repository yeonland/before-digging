// 시·군·구 문화유산 담당 부서 이름 (scripts/update-departments.mjs로 행정표준코드 기관코드에서 만듦)

// 부서 전화번호 한 줄 (data/department-phones.json). scripts/update-department-phones.mjs로 국가유산포털에서 만듦
export interface DepartmentPhone {
    department: string;
    phone: string;
    source?: string; // 번호가 나온 곳
    when?: string; // 위치에 따라 담당이 다를 때 언제 거는 번호인지 (예: 수원화성 주변이면). 이 값이 있으면 모두 보여줌
    fixed?: boolean; // 지자체 홈페이지 등에서 따로 찾은 번호 (자동 갱신이 덮어쓰지 않음)
    confirmed?: boolean; // 문화유산 담당 부서로 안내된 것을 확인함 (부서 이름도 기관코드 자료 대신 이것을 씀)
}

export interface DepartmentData {
    baseDate?: string;
    phones?: Record<string, DepartmentPhone[]>;
    districts: Record<string, { departments: string[]; sure: boolean }>;
}

export interface FoundDepartment {
    key: string;
    departments: string[];
    sure: boolean;
}

// 처음 진단할 때 필요하므로 따로 나눠 받음 (departments.json은 매달 자동 갱신, 전화번호는 그때 지워지지 않게 다른 파일)
export function loadDepartments(): Promise<DepartmentData | null> {
    return Promise.all([import('../../data/departments.json'), import('../../data/department-phones.json')])
        .then(([departments, phones]) => ({
            ...(departments.default as DepartmentData),
            phones: phones.default.districts as Record<string, DepartmentPhone[]>
        }))
        .catch(() => null);
}

// 기관코드 자료와 주소의 시·도 이름이 다를 수 있어 맞춤 (예: 2026년 전남·광주 통합)
const SIDO_ALIASES: Record<string, string> = {
    전라남도: '전남광주통합특별시',
    광주광역시: '전남광주통합특별시',
    강원도: '강원특별자치도',
    전라북도: '전북특별자치도'
};

// 시·군·구 이름으로 자료에서 그 지자체를 찾음
function findDistrictKey(districts: Record<string, unknown>, district: string): string | null {
    const [sido, sigungu] = district.split(' ');
    const alias = `${SIDO_ALIASES[sido] || sido} ${sigungu}`;
    if (districts[district]) return district;
    if (!sigungu) return null;
    if (districts[alias]) return alias;

    // 시·도 이름이 또 바뀐 경우: 시·군·구 이름이 하나뿐이면 그것으로
    const matches = Object.keys(districts).filter(name => name.endsWith(` ${sigungu}`));
    return matches.length === 1 ? matches[0] : null;
}

export function findDepartment(data: DepartmentData | null, district: string | null): FoundDepartment | null {
    if (!data || !district) return null;
    const key = findDistrictKey(data.districts, district);
    return key ? { key, ...data.districts[key] } : null;
}

// 번호가 여러 줄이면 부서 이름에 이 낱말이 든 줄을 먼저 씀 (앞 순위부터)
const PHONE_KEYWORDS = [
    ['문화유산', '문화재'],
    ['유산', '역사문화', '관광문화']
];

// 관할 시·군·구의 문화유산 담당 부서 전화번호 (번호가 비어 있는 줄은 뺌, 없으면 빈 목록. 보통 하나)
// 자료가 모두 국가유산포털의 문화유산 문의처라서 부서 이름에 낱말이 없어도(문화관광과, 문화예술과 등) 씀
// 엉뚱한 곳에 전화하지 않게, 시·군·구 이름만 같은 다른 시·도(고성군, 중구 등)의 번호는 쓰지 않음
export function findPhones(data: DepartmentData | null, district: string | null): DepartmentPhone[] {
    if (!data?.phones || !district) return [];
    const [sido, ...rest] = district.split(' ');
    const alias = [SIDO_ALIASES[sido] || sido, ...rest].join(' ');
    const rows = (data.phones[district] || data.phones[alias] || []).filter(row => /\d/.test(row.phone || ''));
    if (rows.some(row => row.when)) return rows;
    for (const keywords of PHONE_KEYWORDS) {
        const row = rows.find(item => keywords.some(word => item.department.includes(word)));
        if (row) return [row];
    }
    return rows.slice(0, 1);
}

// 부서가 속한 청 이름: 종로구 → 종로구청, 세종특별자치시 → 세종특별자치시청
export function officeName(district: string): string {
    const name = district.split(' ').pop() || district;
    return /(시|군|구)$/.test(name) ? `${name}청` : name;
}

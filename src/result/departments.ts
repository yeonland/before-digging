// 시·군·구 문화유산 담당 부서 이름 (scripts/update-departments.mjs로 행정표준코드 기관코드에서 만듦)

// 부서 전화번호 한 줄 (data/department-phones.json). 기관코드 자료에는 전화번호가 없어 따로 둠
export interface DepartmentPhone {
    department: string;
    phone: string;
    source?: string; // 번호가 나온 곳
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

// 부서 이름에 들어 있으면 담당 부서로 보는 낱말 (앞 순위부터 찾음)
const PHONE_KEYWORDS = [
    ['문화유산', '문화재'],
    ['유산', '역사문화', '관광문화']
];

// 관할 시·군·구의 문화유산 담당 부서 전화번호 (번호가 비어 있는 줄은 뺌, 없으면 null)
// 전화번호 자료에는 일부 지자체만 있으므로, 이름만 같은 다른 시·도의 구(중구 등)로 이어지지 않게 전체 목록에서 찾은 이름을 씀
export function findPhone(data: DepartmentData | null, district: string | null): DepartmentPhone | null {
    if (!data?.phones || !district) return null;
    const key = findDistrictKey(data.districts, district) || district;
    const rows = (data.phones[key] || []).filter(row => /\d/.test(row.phone || ''));
    for (const keywords of PHONE_KEYWORDS) {
        const row = rows.find(item => keywords.some(word => item.department.includes(word)));
        if (row) return row;
    }
    return null;
}

// 부서가 속한 청 이름: 종로구 → 종로구청, 세종특별자치시 → 세종특별자치시청
export function officeName(district: string): string {
    const name = district.split(' ').pop() || district;
    return /(시|군|구)$/.test(name) ? `${name}청` : name;
}

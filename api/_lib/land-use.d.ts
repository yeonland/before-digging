// land-use.js 중 api/parcel.ts가 쓰는 것만 적은 타입 선언 (실제 구현은 land-use.js)
import type { LandUseItem } from '../../src/shared/types';

export function fetchLandUse(pnu: string, apiKey: string, registeredDomain: string): Promise<LandUseItem[]>;

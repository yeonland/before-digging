// analyze.js 중 api/parcel.ts가 쓰는 것만 적은 타입 선언 (실제 구현은 analyze.js)
// 주의: 이 선언은 analyze.js 본문과 자동으로 대조되지 않음. analyze.js 응답을 바꾸면 여기도 맞춰야 함
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import type { AnalysisResult } from '../../src/shared/types';

type Boundary = Polygon | MultiPolygon;
type BBox = [number, number, number, number];

export interface VworldFeature<P> {
    type: 'Feature';
    geometry: Boundary;
    properties: P;
}

// 경계 주변의 국가유산 자료. parcel.ts는 받은 그대로 analyze에 넘기기만 함
export interface AreaData {
    zones: unknown[] | null;
    sites: unknown[] | null;
    surveys: unknown[] | null;
    allowance: unknown[] | null;
    world: unknown[] | null;
}

// P: 부르는 쪽이 그 레이어에서 쓰는 속성 (VWorld 응답을 검사하지는 않음)
export function fetchVworldFeatures<P>(
    data: string,
    geomFilter: string,
    apiKey: string,
    registeredDomain: string,
    options?: { size?: number; maxPages?: number }
): Promise<VworldFeature<P>[] & { truncated: boolean }>;

export function fetchAreaData(
    bbox: BBox,
    apiKey: string,
    registeredDomain: string,
    options?: { wide?: boolean }
): Promise<AreaData>;

// 경계 정보(parcel)·토지이용계획(landUse)은 부르는 쪽이 붙임
export function analyze(
    targetFeature: Feature<Boundary>,
    data: AreaData
): Promise<Omit<AnalysisResult, 'target' | 'parcel' | 'landUse'>>;

export function getBbox(geometry: Boundary): BBox;

export function roundArea(value: number): number;

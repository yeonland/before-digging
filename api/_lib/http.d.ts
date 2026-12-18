// http.js의 타입 선언 (실제 구현은 http.js)
import type { VercelRequest, VercelResponse } from '@vercel/node';

export const CACHE_ONE_DAY: string;

// 허용한 요청 방식이 아니면 405로 답하고 false
export function allowMethods(req: VercelRequest, res: VercelResponse, methods?: string[]): boolean;

// VWorld 인증값. 키가 없으면 500으로 답하고 null
export function vworldAuth(req: VercelRequest, res: VercelResponse): { apiKey: string; registeredDomain: string } | null;

export function inKorea(lng: number, lat: number): boolean;

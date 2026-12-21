// 땅파기전 화면: 지도, 검색창, 진단 결과 패널을 묶고 진단 흐름(필지 클릭·검색·도면·공유 링크)을 다룸
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type L from 'leaflet';
import { createMap, type MapController } from './map/createMap';
import { CompactParcelPopup, ParcelPopup, PointPopup } from './map/Popups';
import { SearchBox } from './search/SearchBox';
import { ResultPanel, type ResultOptions, type TabId } from './result/ResultPanel';
import { buildRisk } from './result/guidance.js';
import { loadDepartments, type DepartmentData } from './result/departments';
import { buildShareUrl, readSharedLink, type LatLng, type PanelInputs, type SharedLink } from './result/share';
import { SiteSetup, SiteTable, type SiteDraft } from './site/SitePanels';
import { loadDxfSite } from './site/loadDxfSite';
import { fetchAddresses, getJson } from './shared/api';
import { Loading } from './shared/Loading';
import { Sidebar, type SheetState } from './shared/Sidebar';
import { Help } from './help/Help';
import type { AnalysisResult, PointResult, SiteResponse } from './shared/types';

type Panel =
    | { kind: 'message'; title: string; text: string; hint?: string; loadingSince?: number } // 진행 중·실패 안내
    | { kind: 'siteSetup'; draft: SiteDraft }
    | { kind: 'guidance'; id: number; data: AnalysisResult; options: ResultOptions; location: LatLng | null; diagnosedAt: Date };

// React로 그린 내용을 Leaflet 핀 팝업에 넣음 (핀이 지도에서 빠지면 정리)
function setPopupContent(marker: L.Marker, content: ReactNode) {
    const element = document.createElement('div');
    const root = createRoot(element);
    flushSync(() => root.render(content));
    marker.setPopupContent(element);
    marker.once('remove', () => setTimeout(() => root.unmount()));
}

export default function App() {
    const mapElement = useRef<HTMLDivElement>(null);
    const panelElement = useRef<HTMLElement>(null);
    const sidebarElement = useRef<HTMLElement>(null); // 결과가 스크롤되는 곁 패널 (휴대폰은 아래 시트)
    const mapRef = useRef<MapController | null>(null);

    const [panel, setPanel] = useState<Panel | null>(null);
    const [inputs, setInputs] = useState<PanelInputs>({ work: '', landArea: '', floorArea: '', ground: '', depth: '' });
    // 링크에 담을 위치 (새 진단이 끝나기 전에도 바뀜. 결과 패널은 panel.location)
    const [shareLocation, setShareLocation] = useState<LatLng | null>(null);
    const [departments, setDepartments] = useState<DepartmentData | null>(null);
    const [siteResponse, setSiteResponse] = useState<SiteResponse | null>(null);
    const [scrollTarget, setScrollTarget] = useState<{ id: string } | null>(null);
    const [sheet, setSheet] = useState<SheetState>('peek');
    const [tabRequest, setTabRequest] = useState<{ tab: TabId } | null>(null);
    const [showHelp, setShowHelp] = useState(false); // 사용설명서를 결과 자리에 띄움 (닫으면 원래 내용)

    const sharedInputs = useRef<SharedLink | null>(null); // 공유 링크로 열었을 때 처음 한 번 채울 입력값
    const siteDraft = useRef<SiteDraft | null>(null);
    const panelId = useRef(0);

    const scrollTo = (id: string) => setScrollTarget({ id });

    // 새 진단이나 도면 단계로 넘어가면 사용설명서를 닫음
    useEffect(() => setShowHelp(false), [panel]);

    function openHelp() {
        setShowHelp(true);
        scrollTo('result-panel');
    }

    // 결과 패널(또는 그 안의 한 부분)을 보여줌. 휴대폰에서 시트가 접혀 있으면 반쯤 펼침
    useEffect(() => {
        if (!scrollTarget) return;
        setSheet(current => current === 'peek' ? 'half' : current);
        const element = document.getElementById(scrollTarget.id);
        if (element instanceof HTMLDetailsElement) element.open = true;
        // 휴대폰은 시트가 펼쳐지는 중(0.25초)에 스크롤하면 덜 올라가서, 다 펼쳐진 뒤에 이동
        const timer = setTimeout(() => {
            if (scrollTarget.id === 'result-panel' || !element) {
                sidebarElement.current?.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
                element.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        }, isPhone() ? 300 : 0);
        return () => clearTimeout(timer);
    }, [scrollTarget]);

    // options.elevation: 도면에서 읽은 표고. 공유 링크로 열었으면 링크의 입력값을 채움
    function showResultPanel(data: AnalysisResult, options: ResultOptions, location: LatLng | null) {
        const shared = sharedInputs.current;
        sharedInputs.current = null;
        setTabRequest(null); // 지난 결과에서 요청한 탭이 새 결과에 열리지 않게
        const text = (value: number | null | undefined, fallback: string) => value !== null && value !== undefined ? String(value) : fallback;
        setInputs({
            work: shared ? shared.work : '',
            landArea: text(shared?.area, String(Math.round(data.parcel.area))),
            floorArea: text(shared?.floor, ''),
            ground: text(shared?.ground, options.elevation ? String(options.elevation.median) : ''),
            depth: text(shared?.depth, '')
        });
        panelId.current += 1;
        setPanel({ kind: 'guidance', id: panelId.current, data, options, location, diagnosedAt: new Date() });
        sidebarElement.current?.scrollTo({ top: 0 }); // 새 결과는 맨 위부터
    }

    // 결과에 허용기준 구역이 걸쳤거나 세계유산 구역이 걸치거나 가까우면 그 레이어를 켬
    const zoneFlags = (result: AnalysisResult) => {
        const world = result.worldHeritage;
        return {
            allowance: (result.allowance || []).length > 0,
            world: !!world && (world.district.length + world.core.length + world.buffer.length > 0 || !!world.nearest)
        };
    };

    // 한 지점의 필지를 진단 (지도 클릭, 주소 검색, 공유 링크에서 사용)
    async function diagnose(latlng: LatLng) {
        const controller = mapRef.current!;
        // 응답이 늦게 와도 이 클릭의 핀에만 결과를 넣도록 지역 변수로 보관
        const marker = controller.placeMarker(latlng);
        // 팝업이 지도 위 검색창에 가리지 않게 위쪽 여백을 두고 지도를 옮김
        marker.bindPopup('필지와 국가유산 데이터 확인 중...', { maxWidth: 320, autoPanPaddingTopLeft: [12, 76] }).openPopup();
        setShareLocation(latlng);
        setPanel({ kind: 'message', title: '진단 결과', text: '필지와 국가유산 데이터를 확인하는 중이에요...', loadingSince: Date.now() });

        const query = `lat=${latlng.lat}&lng=${latlng.lng}`;
        try {
            // 필지 단위로 진단하고, 지적도에 없는 곳이면 클릭 지점만 진단
            const data = await getJson<AnalysisResult | { parcel: null }>(`/api/parcel?${query}`);
            if (!controller.isActiveMarker(marker)) return; // 그사이 다른 곳을 눌렀으면 무시
            if (data.parcel) {
                const result = data as AnalysisResult;
                controller.highlightParcel(result.parcel.geometry);
                controller.showZoneLayers(zoneFlags(result));
                // 휴대폰은 결과 창과 내용이 겹쳐서 짧은 팝업 + 그 부분으로 가는 버튼만
                setPopupContent(marker, isPhone()
                    ? <CompactParcelPopup data={result} onJump={target => {
                        if (target === 'overlap') {
                            scrollTo('overlap-list');
                        } else {
                            setTabRequest({ tab: target });
                            setSheet(current => current === 'peek' ? 'half' : current);
                        }
                    }} />
                    : <ParcelPopup data={result} onShowPanel={() => scrollTo('result-panel')} onShowOverlaps={() => scrollTo('overlap-list')} />
                );
                showResultPanel(result, {}, latlng);
                return;
            }
            setPanel(null);
            const pointData = await getJson<PointResult>(`/api/heritage?${query}`);
            setPopupContent(marker, <PointPopup data={pointData} />);
        } catch (error) {
            console.error('진단 오류:', error);
            if (!controller.isActiveMarker(marker)) return;
            marker.setPopupContent('국가유산 데이터를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.');
            setPanel({ kind: 'message', title: '진단 결과', text: '국가유산 데이터를 확인하지 못했어요. 잠시 후 같은 곳을 다시 눌러 주세요.' });
        }
    }

    // 지도를 그 위치로 옮기고 진단 (주소 검색, 공유 링크)
    function diagnoseAt(latlng: LatLng) {
        mapRef.current!.map.setView([latlng.lat, latlng.lng], 18);
        diagnose(latlng);
    }

    // 지도 클릭과 공유 링크는 지도를 만들 때 한 번만 연결하므로, 항상 최신 함수를 부르도록 ref로 넘김
    const latest = useRef({ diagnose, diagnoseAt });
    latest.current = { diagnose, diagnoseAt };

    useEffect(() => {
        const controller = createMap(mapElement.current!, latlng => latest.current.diagnose(latlng));
        mapRef.current = controller;
        loadDepartments().then(setDepartments);

        // 공유 링크로 열었으면 그 위치를 바로 진단
        const shared = readSharedLink(window.location.search);
        if (shared) {
            sharedInputs.current = shared;
            latest.current.diagnoseAt(shared.location);
        }
        return () => {
            controller.map.remove();
            mapRef.current = null;
        };
    }, []);

    // ---------------------------------------------------------------
    // 도면(DXF)으로 사업부지 진단: 파일 고르기 → 경계 레이어·좌표계 고르기 → 부지 전체 + 필지별 진단
    // 도면 파일은 브라우저 안에서만 읽고, 서버에는 바꾼 경계 좌표만 보냄
    // ---------------------------------------------------------------
    // loading: 기다리는 중이면 도는 원과 지난 시간을 함께 보여줌
    function showSiteMessage(text: string, options: { loading?: boolean; hint?: string } = {}) {
        setPanel({ kind: 'message', title: '도면으로 사업부지 진단', text, hint: options.hint, loadingSince: options.loading ? Date.now() : undefined });
        scrollTo('result-panel');
    }

    async function handleDxfFile(file: File) {
        showSiteMessage('도면을 읽는 중이에요...', { loading: true });
        try {
            const dxf = await loadDxfSite();
            const { layers, elevations } = dxf.readBoundaries(dxf.decodeDxf(await file.arrayBuffer()));
            if (layers.length === 0) {
                showSiteMessage('도면에서 닫힌 경계선(닫힌 폴리라인)을 찾지 못했어요. 사업부지 경계를 닫힌 폴리라인으로 그린 DXF인지 확인해 주세요.');
                return;
            }
            await showSiteSetup({ fileName: file.name, layers, elevations, layerIndex: 0, crs: null, candidates: [] });
        } catch (error) {
            console.error('도면 읽기 오류:', error);
            showSiteMessage('도면을 읽지 못했어요. DXF 형식(ASCII)으로 저장한 파일인지 확인해 주세요.');
        }
    }

    // 1. 경계 레이어, 2. 좌표계 고르기. 좌표계 후보마다 그렇게 읽으면 어느 주소가 되는지 보여줌
    async function showSiteSetup(next: SiteDraft) {
        siteDraft.current = next;
        showSiteMessage('좌표계 후보 위치를 확인하는 중이에요...', { loading: true });

        const dxf = await loadDxfSite();
        const candidates = dxf.crsCandidates(next.layers[next.layerIndex]);
        const addresses = await fetchAddresses(candidates.map(item => item.center));
        if (next !== siteDraft.current) return; // 그사이 다른 파일이나 레이어를 골랐으면 무시

        // 지적도에 없는 곳(바다·국외)으로 떨어지는 후보는 뺌
        const found = candidates
            .map((item, index) => ({ ...item, address: addresses[index] || '' }))
            .filter(item => item.address);
        let crs = found.some(item => item.code === next.crs) ? next.crs : null;
        if (found.length === 1) crs = found[0].code;

        updateDraft({ ...next, candidates: found, crs });
        if (crs) await previewSite(next.layers[next.layerIndex], crs);
    }

    function updateDraft(draft: SiteDraft) {
        siteDraft.current = draft;
        setPanel({ kind: 'siteSetup', draft });
    }

    async function previewSite(layer: SiteDraft['layers'][number], crs: number) {
        const dxf = await loadDxfSite();
        mapRef.current!.showSiteBoundary(dxf.toGeometry(layer, crs));
    }

    async function runSite() {
        const draft = siteDraft.current!;
        const layer = draft.layers[draft.layerIndex];
        const dxf = await loadDxfSite();
        const geometry = dxf.toGeometry(layer, draft.crs!);
        showSiteMessage('사업부지와 걸친 필지를 진단하는 중이에요...', {
            loading: true,
            hint: '부지에 걸친 필지마다 국가유산 구역·문화유적·조사 이력을 확인해요. 필지가 많으면 1분 가까이 걸릴 수 있으니 이 화면에서 기다려 주세요.'
        });
        try {
            const response = await fetch('/api/site', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ geometry })
            });
            const data = await response.json();
            if (!response.ok) {
                showSiteMessage(data.message || '사업부지를 진단하지 못했어요. 잠시 후 다시 시도해 주세요.');
                return;
            }
            if (data.parcels.length === 0) {
                showSiteMessage('경계 안에서 필지를 찾지 못했어요. 좌표계를 다시 확인해 주세요.');
                return;
            }
            const site: SiteResponse = {
                ...data,
                parcels: data.parcels.map((item: AnalysisResult) => ({ ...item, risk: buildRisk(item) })),
                // 고른 경계 안의 표고 (측량 현황도라면 표고점 글자, 등고선 높이)
                elevation: dxf.siteElevation(layer, draft.elevations)
            };
            setSiteResponse(site);
            showSitePanel(site);
        } catch (error) {
            console.error('사업부지 진단 오류:', error);
            showSiteMessage('사업부지를 진단하지 못했어요. 잠시 후 다시 시도해 주세요.');
        }
    }

    // 부지 전체 진단: 위험도·해야 할 일은 부지 경계 기준, 아래에 필지별 표
    function showSitePanel(data: SiteResponse) {
        const first = data.parcels[0].parcel.address.split(' ');
        const place = first.slice(0, /세종/.test(first[0]) ? 2 : 3).join(' ');
        const siteData: AnalysisResult = {
            ...data.result,
            target: 'site',
            parcel: {
                address: `${place} 일원 (도면 사업부지, ${data.site.parcelCount}필지)`,
                jibun: '',
                area: data.site.area,
                geometry: data.site.geometry
            }
        };

        setShareLocation(null);
        showResultPanel(siteData, {
            title: '도면 사업부지 진단 결과',
            areaLabel: '부지 면적',
            siteTable: true,
            shareable: false,
            elevation: data.elevation
        }, null);

        const controller = mapRef.current!;
        controller.highlightParcel(null);
        controller.showZoneLayers(zoneFlags(siteData));
        controller.drawSiteParcels(
            data.parcels.map(item => ({
                geometry: item.parcel.geometry,
                level: item.risk.level,
                tooltip: `${item.parcel.address} · 위험도 ${item.risk.icon} ${item.risk.label}`
            })),
            data.site.geometry,
            index => showSiteParcel(data, index)
        );
        scrollTo('result-panel');
    }

    function showSiteParcel(data: SiteResponse, index: number) {
        const item = data.parcels[index];
        mapRef.current!.highlightParcel(item.parcel.geometry);
        showResultPanel(item, { back: true, shareable: false }, null);
        scrollTo('result-panel');
    }

    // ---------------------------------------------------------------
    // 결과 공유
    // - 링크: 진단한 위치(+ 공사 종류·면적 입력)를 주소창에 담음. 결과를 저장하지 않고, 열 때 그 시점 데이터로 다시 진단
    // - PDF: 브라우저 인쇄로 결과 패널만 출력 (펼쳐보기는 모두 펼침, 진단 일시·링크·출처 포함)
    // ---------------------------------------------------------------
    const guidance = panel && panel.kind === 'guidance' ? panel : null;
    // 입력값은 패널이 지금 위치의 결과일 때만 담음 (다른 곳을 눌러 진단 중이면 이전 입력을 섞지 않음)
    const shareInputs = guidance && guidance.location === shareLocation
        ? { values: inputs, parcelArea: guidance.data.parcel.area }
        : null;
    const shareUrl = buildShareUrl(shareLocation, shareInputs);

    // 주소창을 지금 결과의 링크로 바꿈 (뒤로 가기 기록은 남기지 않음)
    useEffect(() => {
        if (shareUrl !== window.location.href) history.replaceState(null, '', shareUrl);
    }, [shareUrl]);

    // 인쇄 직전: 펼쳐보기를 모두 펼치고, 인쇄 뒤에 원래대로
    useEffect(() => {
        let saved: [HTMLDetailsElement, boolean][] = [];
        const before = () => {
            if (!panelElement.current) return;
            saved = [...panelElement.current.querySelectorAll('details')].map(element => [element, element.open]);
            saved.forEach(([element]) => { element.open = true; });
        };
        const after = () => {
            saved.forEach(([element, open]) => { element.open = open; });
            saved = [];
        };
        window.addEventListener('beforeprint', before);
        window.addEventListener('afterprint', after);
        return () => {
            window.removeEventListener('beforeprint', before);
            window.removeEventListener('afterprint', after);
        };
    }, []);

    let panelContent: ReactNode = null;
    if (panel?.kind === 'message') {
        panelContent = (
            <>
                <h3>{panel.title}</h3>
                {panel.loadingSince ? <Loading text={panel.text} since={panel.loadingSince} /> : <p>{panel.text}</p>}
                {panel.hint && <p className="panel-sub">{panel.hint}</p>}
            </>
        );
    } else if (panel?.kind === 'siteSetup') {
        const draft = panel.draft;
        panelContent = (
            <SiteSetup
                draft={draft}
                onLayerChange={index => showSiteSetup({ ...draft, layerIndex: index })}
                onCrsChange={code => {
                    updateDraft({ ...draft, crs: code });
                    previewSite(draft.layers[draft.layerIndex], code);
                }}
                onRun={runSite}
            />
        );
    } else if (guidance) {
        panelContent = (
            <>
                <div className="print-only">
                    <div className="print-title">땅파기전 · 문화유산 사전 확인 결과</div>
                    <div>진단 일시: {guidance.diagnosedAt.toLocaleString('ko-KR')}</div>
                    {shareLocation && <div className="print-link">다시 보기: {shareUrl}</div>}
                    <div>공공데이터는 바뀔 수 있어서, 같은 위치도 나중에 다시 진단하면 결과가 달라질 수 있어요.</div>
                </div>
                <ResultPanel
                    key={guidance.id}
                    tabRequest={tabRequest}
                    data={guidance.data}
                    options={guidance.options}
                    inputs={inputs}
                    onInputsChange={setInputs}
                    shareUrl={guidance.options.shareable !== false && guidance.location ? shareUrl : null}
                    departments={departments}
                    siteTable={guidance.options.siteTable && siteResponse
                        ? <SiteTable data={siteResponse} onSelect={index => showSiteParcel(siteResponse, index)} />
                        : null}
                    onBack={() => siteResponse && showSitePanel(siteResponse)}
                />
            </>
        );
    }

    return (
        <div className="app">
            <div className="map-area">
                <div id="map" ref={mapElement} />
                <SearchBox onGo={result => diagnoseAt({ lat: result.lat, lng: result.lng })} onDxfFile={handleDxfFile} onHelp={openHelp} />
            </div>
            <Sidebar sheet={sheet} onSheetChange={setSheet} scrollRef={sidebarElement}>
                {/* 진단 결과 패널: 아무것도 고르지 않았으면 사용 안내 */}
                <section id="result-panel" ref={panelElement}>
                    {showHelp ? <Help onClose={() => setShowHelp(false)} /> : panelContent || <Intro onHelp={openHelp} />}
                </section>
                <p id="data-source">
                    출처: 국가유산청 국가유산 공간정보서비스(문화유적분포지도, 국가유산조사구역), 국토교통부 브이월드(국가유산 지정/보호구역, 지적도, 토지이용계획), OpenStreetMap
                </p>
            </Sidebar>
        </div>
    );
}

// 휴대폰 배치(하단 시트)인지. CSS의 768px 기준과 같음
function isPhone() {
    return window.matchMedia('(max-width: 768px)').matches;
}

// 처음 열었을 때 결과 자리에 보여주는 사용 안내
function Intro({ onHelp }: { onHelp: () => void }) {
    return (
        <div className="intro">
            <h3>땅파기전</h3>
            <p className="intro-lead">공사 전에 땅속 문화유산과 토지 규제를 미리 확인해요.</p>
            <ol className="intro-steps">
                <li><b>지도에서 땅을 누르거나</b> 검색창에 주소·지번을 넣으세요.</li>
                <li>그 필지의 <b>국가유산 위험도</b>, 해야 할 일, 비용, <b>다른 토지 규제</b>를 보여줘요.</li>
                <li>사업부지가 여러 필지면 <b>도면(DXF)</b>을 올려 한 번에 진단할 수 있어요.</li>
            </ol>
            <button type="button" className="go-panel" onClick={onHelp}>사용설명서 보기</button>
            <p className="disclaimer">공공데이터와 법령을 바탕으로 한 참고자료이며 법적 판단을 대신하지 않아요.</p>
        </div>
    );
}

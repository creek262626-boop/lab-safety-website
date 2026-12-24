import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  PackagePlus, Settings, Download, Users, ShieldAlert, 
  CheckCircle, XCircle, Trash2, Database, ArrowRightLeft, LayoutDashboard, 
  LogOut, FlaskConical, ClipboardList, Lock, Filter, Info, History, AlertTriangle,
  Menu, X, ChevronRight, Cloud, WifiOff, Globe2, RotateCcw,
  Search, Edit2, Upload, FileSpreadsheet, Bell, Megaphone, MoveRight, Mail, ClipboardCheck, Printer
} from 'lucide-react';

// --- Firebase Imports ---
import { initializeApp } from "firebase/app";
import { getAuth, signInAnonymously, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "firebase/auth";
/*
 * 🔐 권한 구조 (함께 전달된 firestore.rules 파일을 Firebase 콘솔 → Firestore → 규칙 탭에 붙여넣으세요)
 *  - 실험실 사용자: 익명 접속. 현황 보기 + 반출입 "신청 등록"만 가능
 *  - 관리자: Firebase Authentication 의 이메일/비밀번호 계정으로 로그인. 승인·재고 수정 등 모든 작업 가능
 *  - 실제 권한은 firestore.rules 가 서버에서 검사합니다. 관리자 이메일은 규칙 파일에 적습니다.
 */
import { getFirestore, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, onSnapshot, query, writeBatch, runTransaction, getDoc, deleteField, getDocs, where, orderBy, limit, enableMultiTabIndexedDbPersistence } from "firebase/firestore";

// Firebase 웹 설정값은 공개되어도 되는 값입니다. 데이터 보호는 firestore.rules 가 담당합니다.
const firebaseConfig = {
  apiKey: "AIzaSyDzBq5nl4P-KTISJOMDnqjcz9-4Bk3QbAU",
  authDomain: "metanol-c3990.firebaseapp.com",
  projectId: "metanol-c3990",
  storageBucket: "metanol-c3990.firebasestorage.app",
  messagingSenderId: "228520448694",
  appId: "1:228520448694:web:ae8e9f5bc8926a2243cc17",
  measurementId: "G-2Z7BDCB7V1"
};

// --- Helper Functions ---
// ✅ 브라우저 시간대에 관계없이 로컬 날짜 기준으로 일관되게 반환
// (서버 타임스탬프와 혼용 시 주의: processedAt 등은 serverTimestamp()로 대체 권장)
const getTodayString = () => {
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const getDateDaysAgoString = (days) => {
  const date = new Date();
  date.setDate(date.getDate() - Number(days || 0));
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const HISTORY_DEFAULT_LOOKBACK_DAYS = 30; // 기록 화면 기본 조회 기간 (길수록 읽기 횟수 증가)
const HISTORY_DEFAULT_LIMIT = 1000;
const REQUESTS_RECENT_LOOKBACK_DAYS = 30;
const REQUESTS_RECENT_LIMIT = 250;
const REQUESTS_CACHE_TTL_MS = 60 * 1000;
const HISTORY_CACHE_TTL_MS = 60 * 1000;
const NOTICES_PUBLIC_LIMIT = 10;   // 로그인 화면에서 읽는 최근 공지 수
const NOTICES_ADMIN_LIMIT = 50;    // 공지 관리 화면에서 읽는 공지 수
const MY_LAB_REQUESTS_LIMIT = 60;  // 연구원 신청 현황에서 읽는 최근 신청 수


// ──────────────────────────────────────────────────────────
// 수량 헬퍼: 소수점 오차 제거 · 단위 환산 · 병/캔 표시
// ──────────────────────────────────────────────────────────
const QTY_DECIMALS = 3;
// 0.1 + 0.2 = 0.30000000000000004 같은 오차를 저장 전에 제거 (소수 셋째 자리)
const roundQty = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const factor = 10 ** QTY_DECIMALS;
    const rounded = Math.round((num + Math.sign(num) * Number.EPSILON) * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
};
// 화면 표시용: 불필요한 0 없이 (예: 4 → "4", 0.5 → "0.5", 1234.5 → "1,234.5")
const formatQty = (value) => roundQty(value).toLocaleString('ko-KR', { maximumFractionDigits: QTY_DECIMALS });

// 단위 → 기준 단위(L 또는 kg)와 환산 배율
const UNIT_INFO = {
    'l': { base: 'L', factor: 1 },
    'ml': { base: 'L', factor: 0.001 },
    'kg': { base: 'kg', factor: 1 },
    'g': { base: 'kg', factor: 0.001 },
};
const getUnitInfo = (unit) => UNIT_INFO[String(unit || 'L').trim().toLowerCase()] || { base: String(unit || 'L').trim() || 'L', factor: 1 };
const toBaseAmount = (amount, unit) => roundQty(Number(amount || 0) * getUnitInfo(unit).factor);
const QTY_UNITS = ['L', 'mL', 'kg', 'g'];

// 품목 목록을 기준 단위별로 합산 → { L: 12.5, kg: 3 }
const sumByBaseUnit = (items) => items.reduce((acc, item) => {
    const { base, factor } = getUnitInfo(item.unit);
    acc[base] = roundQty((acc[base] || 0) + Number(item.amount || 0) * factor);
    return acc;
}, {});
const formatUnitTotals = (totals) => {
    const parts = Object.entries(totals).filter(([, v]) => v > 0).map(([unit, v]) => `${formatQty(v)}${unit}`);
    return parts.length > 0 ? parts.join(' · ') : '0L';
};

// 병/캔 수는 저장값 대신 항상 "수량 ÷ 1개 용량"으로 계산 (예: 8.5L, 4L병 → "2병 + 0.5L")
const getBottleBreakdown = (amount, bottleSize) => {
    const size = Number(bottleSize);
    const total = roundQty(amount);
    if (!(size > 0) || !(total > 0)) return null;
    const full = Math.floor(roundQty(total / size) + 1e-9);
    const remainder = roundQty(total - full * size);
    return { full, remainder: remainder > 0 ? remainder : 0 };
};
const formatBottleText = (amount, unit, bottleSize, bottleUnit) => {
    const breakdown = getBottleBreakdown(amount, bottleSize);
    if (!breakdown || !bottleUnit) return '';
    const u = unit || 'L';
    if (breakdown.full === 0) return `${formatQty(breakdown.remainder)}${u} (1${bottleUnit} 미만)`;
    return breakdown.remainder > 0
        ? `${breakdown.full}${bottleUnit} + ${formatQty(breakdown.remainder)}${u}`
        : `${breakdown.full}${bottleUnit}`;
};

// ──────────────────────────────────────────────────────────
// 저장소 운영시간 + 캘린더 알림(.ics) 만들기
//  ▶ 운영시간이 바뀌면 아래 STORAGE_HOURS 만 고치면 됩니다.
// ──────────────────────────────────────────────────────────
const STORAGE_HOURS = {
    '제1과학기술관': { room: '116호', monWedFri: ['13:30', '13:40'], tueThu: ['11:00', '11:10'] },
    '제1공학관': { room: '131호', monWedFri: ['13:45', '13:55'], tueThu: ['11:15', '11:25'] },
    '동물실험동': { room: '116호', monWedFri: ['14:00', '14:10'], tueThu: ['11:30', '11:40'] },
};
const CALENDAR_ALARM_MINUTES = 10; // 캘린더 알림: 운영 시작 몇 분 전

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
// 해당 날짜의 저장소 운영시간 → { start, end, room, weekday } / 운영하지 않는 날이면 null
const getStorageHours = (storage, dateStr) => {
    const info = STORAGE_HOURS[storage];
    if (!info || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
    const [y, m, d] = dateStr.split('-').map(Number);
    const day = new Date(y, m - 1, d).getDay();
    const slot = [1, 3, 5].includes(day) ? info.monWedFri : [2, 4].includes(day) ? info.tueThu : null;
    if (!slot) return null;
    return { start: slot[0], end: slot[1], room: info.room, weekday: WEEKDAY_KO[day] };
};
const formatDateWithWeekday = (dateStr) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return dateStr || '-';
    const [y, m, d] = dateStr.split('-').map(Number);
    return `${m}/${d}(${WEEKDAY_KO[new Date(y, m - 1, d).getDay()]})`;
};

// 한국 시간(KST, UTC+9) 날짜·시각 → 캘린더용 UTC 문자열 (예: 20261208T021500Z)
const toIcsUtc = (dateStr, time) => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    return new Date(Date.UTC(y, m - 1, d, hh - 9, mm)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
};
const icsEscape = (text) => String(text || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// 같은 날·같은 저장소 신청을 한 일정으로 묶음 → [{ date, storage, hours, lines }]
const groupCalendarEvents = (items) => {
    const groups = new Map();
    items.forEach((item) => {
        const hours = getStorageHours(item.storage, item.actionDate);
        if (!hours) return;
        const key = `${item.actionDate}_${item.storage}`;
        if (!groups.has(key)) groups.set(key, { date: item.actionDate, storage: item.storage, labName: item.labName, hours, lines: [] });
        groups.get(key).lines.push(`${item.type === 'OUT' ? '반출' : '반입'} ${item.chemicalName} ${item.amountText || ''}`.trim());
    });
    return [...groups.values()].sort((a, b) => a.date.localeCompare(b.date));
};

const buildIcsCalendar = (events) => {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const body = events.map((ev, index) => {
        const title = `위험물 저장소 ${ev.lines.some(l => l.startsWith('반출')) && ev.lines.some(l => l.startsWith('반입')) ? '반출입' : ev.lines[0].startsWith('반출') ? '반출' : '반입'} (${ev.storage} ${ev.hours.room})`;
        const description = [`운영시간 ${ev.hours.start}~${ev.hours.end}`, ev.labName ? `실험실: ${ev.labName}` : '', ...ev.lines].filter(Boolean).join('\n');
        return [
            'BEGIN:VEVENT',
            `UID:hazmat-${ev.date}-${index}-${Date.now()}@hazmat-storage`,
            `DTSTAMP:${stamp}`,
            `DTSTART:${toIcsUtc(ev.date, ev.hours.start)}`,
            `DTEND:${toIcsUtc(ev.date, ev.hours.end)}`,
            `SUMMARY:${icsEscape(title)}`,
            `LOCATION:${icsEscape(`${ev.storage} ${ev.hours.room}`)}`,
            `DESCRIPTION:${icsEscape(description)}`,
            'BEGIN:VALARM',
            'ACTION:DISPLAY',
            `DESCRIPTION:${icsEscape(`${CALENDAR_ALARM_MINUTES}분 후 ${ev.storage} 저장소 운영 시작 (${ev.hours.start}~${ev.hours.end})`)}`,
            `TRIGGER:-PT${CALENDAR_ALARM_MINUTES}M`,
            'END:VALARM',
            'END:VEVENT',
        ].join('\r\n');
    });
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hazmat Storage//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...body, 'END:VCALENDAR'].join('\r\n');
};

// 캘린더 파일 내려받기 (아이폰은 바로 '캘린더에 추가' 화면이 뜨도록 처리)
const downloadIcsFile = (events) => {
    if (!events || events.length === 0) return;
    const ics = buildIcsCalendar(events);
    const isIOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    if (isIOS) {
        window.location.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
        return;
    }
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `저장소_방문_${events[0].date}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// 구글 캘린더 웹으로 바로 추가 (구글 계정을 쓰는 사람용)
const buildGoogleCalendarUrl = (ev) => {
    const title = `위험물 저장소 방문 (${ev.storage} ${ev.hours.room})`;
    const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: title,
        dates: `${toIcsUtc(ev.date, ev.hours.start)}/${toIcsUtc(ev.date, ev.hours.end)}`,
        details: [`운영시간 ${ev.hours.start}~${ev.hours.end}`, ev.labName ? `실험실: ${ev.labName}` : '', ...ev.lines].filter(Boolean).join('\n'),
        location: `${ev.storage} ${ev.hours.room}`,
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

const HISTORY_TYPE_META = {
    IN: { label: '반입', className: 'bg-emerald-100 text-emerald-700' },
    OUT: { label: '반출', className: 'bg-rose-100 text-rose-700' },
    MOVE: { label: '선반 이동', className: 'bg-violet-100 text-violet-700' },
    ADJUST: { label: '재고 보정', className: 'bg-amber-100 text-amber-700' },
};
const getHistoryTypeMeta = (type) => HISTORY_TYPE_META[type] || { label: type || '-', className: 'bg-slate-100 text-slate-600' };

const STORAGE_NAMES = ['제1공학관', '제1과학기술관', '동물실험동'];
const CHEM_TYPE_OPTIONS = ['1석유류(비)', '1석유류(수)', '알코올류', '2석유류(비)', '2석유류(수)', '3석유류(비)', '3석유류(수)', '4석유류', '동식물유', '특수인화물', '산화성액체', '유독물질', '해당없음', '미지정'];

const REQUEST_STATUS_META = {
    PENDING: { label: '대기중', className: 'bg-amber-100 text-amber-700' },
    APPROVED: { label: '승인됨', className: 'bg-blue-100 text-blue-700' },
    REJECTED: { label: '반려됨', className: 'bg-rose-100 text-rose-700' },
};
const StatusBadge = ({ status }) => {
    const meta = REQUEST_STATUS_META[status];
    if (!meta) return null;
    return <span className={`inline-flex px-2 py-0.5 rounded-md text-xs font-bold ${meta.className}`}>{meta.label}</span>;
};
const TypeBadge = ({ type }) => {
    const meta = getHistoryTypeMeta(type);
    return <span className={`inline-flex px-2 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${meta.className}`}>{meta.label}</span>;
};

const QUICK_CHEMICAL_BUTTONS = [
    { label: 'Acetone (아세톤)', names: ['Acetone', '아세톤'] },
    { label: 'Acetonitrile (아세토니트릴)', names: ['Acetonitrile', '아세토니트릴'] },
    { label: 'Ethanol (에탄올)', names: ['Ethanol', '에탄올'] },
    { label: 'Ethyl Acetate (에틸아세테이트)', names: ['Ethyl Acetate', '에틸아세테이트'] },
    { label: 'Isopropyl alcohol (이소프로필알코올)', names: ['Isopropyl alcohol', '이소프로필알코올', 'IPA'] },
    { label: 'Methanol (메탄올)', names: ['Methanol', '메탄올'] },
    { label: 'n-Hexane (노말헥산)', names: ['n-Hexane', '노말헥산', 'Hexane'] },
];

const normalizeChemicalKey = (name) => String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();

const getQuickChemicalMeta = (value) => {
    const key = normalizeChemicalKey(value);
    if (!key) return null;
    return QUICK_CHEMICAL_BUTTONS.find(btn => [btn.label, ...btn.names].some(candidate => normalizeChemicalKey(candidate) === key)) || null;
};

const buildChemicalAliases = (chemicalName) => {
    const meta = getQuickChemicalMeta(chemicalName);
    return Array.from(new Set([chemicalName, meta?.label, ...(meta?.names || [])].filter(Boolean)));
};

const getPreferredChemicalLabel = (chemicalName) => {
    const meta = getQuickChemicalMeta(chemicalName);
    return meta?.label || chemicalName || '';
};

const matchesChemicalKeyword = (chemicalName, keyword) => {
    const needle = normalizeChemicalKey(keyword);
    if (!needle) return true;
    return buildChemicalAliases(chemicalName).some(alias => normalizeChemicalKey(alias).includes(needle));
};

const matchesShelfKeyword = (shelf, keyword) => {
    const normalizedShelf = normalizeChemicalKey(shelf).replace(/\s+/g, '');
    const normalizedKeyword = normalizeChemicalKey(keyword).replace(/\s+/g, '');
    return !normalizedKeyword || normalizedShelf.includes(normalizedKeyword);
};

const analyzeShelfAllocations = (value) => {
    const text = String(value || '').replace(/，/g, ',').trim();
    if (!text) return { allocations: [], invalidLines: [] };

    const allocations = [];
    const invalidLines = [];

    text
        .split(/\n|,/)
        .map(line => line.trim())
        .filter(Boolean)
        .forEach((line) => {
            const normalized = line.replace(/\s+/g, ' ').trim();
            let shelf = '';
            let amountText = '';

            if (normalized.includes(':')) {
                const parts = normalized.split(':');
                shelf = parts.shift().trim();
                amountText = parts.join(':').trim();
            } else if (normalized.includes('=')) {
                const parts = normalized.split('=');
                shelf = parts.shift().trim();
                amountText = parts.join('=').trim();
            } else {
                const parts = normalized.split(' ');
                amountText = parts.pop() || '';
                shelf = parts.join(' ').trim();
            }

            const amount = Number(String(amountText).replace(/[^0-9.]/g, ''));
            if (!shelf || !Number.isFinite(amount) || amount <= 0) {
                invalidLines.push(line);
                return;
            }
            allocations.push({ shelf, amount });
        });

    return { allocations, invalidLines };
};

// NOTE: serializeShelfAllocations helper was removed.
// 선반 분할 데이터는 shelfAllocationRows / shelfAllocations 구조로 직접 관리합니다.

const normalizeAllocationRows = (rows, fallbackShelf = '', fallbackAmount = '') => {
    if (Array.isArray(rows) && rows.length > 0) {
        return rows.map(row => ({
            shelf: String(row?.shelf || '').trim(),
            amount: row?.amount === 0 ? '0' : String(row?.amount || '').trim(),
        }));
    }
    return [{
        shelf: String(fallbackShelf || '').trim(),
        amount: fallbackAmount === 0 ? '0' : String(fallbackAmount || '').trim(),
    }];
};

const parseAllocationRows = (rows) => {
    const normalizedRows = Array.isArray(rows) ? rows : [];
    const allocations = [];
    const invalidRows = [];

    normalizedRows.forEach((row, index) => {
        const shelf = String(row?.shelf || '').trim();
        const rawAmount = String(row?.amount ?? '').trim();
        const hasValue = shelf || rawAmount;
        if (!hasValue) return;
        const amount = Number(rawAmount);
        if (!shelf || !Number.isFinite(amount) || amount <= 0) {
            invalidRows.push(index + 1);
            return;
        }
        allocations.push({ shelf, amount });
    });

    return { allocations, invalidRows };
};

const getEditableAllocationRows = (req) => {
    if (Array.isArray(req?.shelfAllocationRows) && req.shelfAllocationRows.length > 0) {
        return normalizeAllocationRows(req.shelfAllocationRows);
    }
    if (Array.isArray(req?.shelfAllocations) && req.shelfAllocations.length > 0) {
        return normalizeAllocationRows(req.shelfAllocations);
    }
    const legacy = analyzeShelfAllocations(req?.shelfAllocationText).allocations;
    if (legacy.length > 0) {
        return normalizeAllocationRows(legacy);
    }
    const fallbackShelf = req?.shelf === '미지정' ? '' : (req?.shelf || '');
    return normalizeAllocationRows([], fallbackShelf, req?.amount || '');
};

const getRequestedAllocations = (req) => {
    const rowResult = parseAllocationRows(req?.shelfAllocationRows);
    if (rowResult.allocations.length > 0 || rowResult.invalidRows.length > 0) {
        return rowResult;
    }
    if (Array.isArray(req?.shelfAllocations) && req.shelfAllocations.length > 0) {
        return { allocations: req.shelfAllocations, invalidRows: [] };
    }
    return analyzeShelfAllocations(req?.shelfAllocationText);
};

const getRequestShelfDisplay = (req) => {
    if (Array.isArray(req?.shelfAllocations) && req.shelfAllocations.length > 0) {
        return req.shelfAllocations.map(item => `${item.shelf}(${formatQty(item.amount)}${req.unit || 'L'})`).join(', ');
    }
    return req?.shelf || '미지정';
};


const isUnspecifiedRequestValue = (value) => {
    const normalized = normalizeChemicalKey(value).replace(/\./g, '');
    return !normalized || ['-', '미지정', '선택', '없음', 'na', 'n/a', 'null', 'undefined'].includes(normalized);
};

const getRequestCompleteness = (req) => {
    const missingFields = [];
    if (isUnspecifiedRequestValue(req?.storage)) missingFields.push('저장소');
    if (isUnspecifiedRequestValue(req?.labName)) missingFields.push('실험실');
    if (isUnspecifiedRequestValue(req?.chemicalName)) missingFields.push('물질명');
    if (isUnspecifiedRequestValue(getManufacturerName(req?.manufacturer))) missingFields.push('제조사');
    if (isUnspecifiedRequestValue(normalizeChemicalType(req?.chemType || req?.type || ''))) missingFields.push('성상');
    if (isUnspecifiedRequestValue(req?.actionDate || req?.date)) missingFields.push('반출입일');

    const amount = Number(req?.amount);
    if (!Number.isFinite(amount) || amount <= 0) missingFields.push('수량');
    if (isUnspecifiedRequestValue(req?.unit)) missingFields.push('단위');

    const allocations = Array.isArray(req?.shelfAllocations) && req.shelfAllocations.length > 0
        ? req.shelfAllocations
        : [{ shelf: req?.shelf || '', amount: req?.amount }];
    if (allocations.some((allocation) => isUnspecifiedRequestValue(allocation?.shelf))) {
        missingFields.push('선반');
    }

    const uniqueMissingFields = Array.from(new Set(missingFields));
    const isComplete = uniqueMissingFields.length === 0;
    return {
        isComplete,
        missingFields: uniqueMissingFields,
        badgeLabel: isComplete ? '입력 완료' : '미지정 있음',
        helperText: isComplete ? '제조사·선반 등 핵심 항목 입력 완료' : `미기입: ${uniqueMissingFields.join(', ')}`,
        cardClass: isComplete ? 'border-emerald-200 bg-emerald-50/60' : 'border-rose-200 bg-rose-50/70',
        rowClass: isComplete ? 'bg-emerald-50/35' : 'bg-rose-50/45',
        badgeClass: isComplete ? 'border border-emerald-200 bg-emerald-100 text-emerald-700' : 'border border-rose-200 bg-rose-100 text-rose-700',
        helperClass: isComplete ? 'text-emerald-700' : 'text-rose-700',
    };
};

const buildHistoryEntriesFromRequest = (req, extraFields = {}) => {
    const fallbackAmount = Number(req?.amount);
    const rawAllocations = Array.isArray(req?.shelfAllocations) && req.shelfAllocations.length > 0
        ? req.shelfAllocations
        : [{ shelf: req?.shelf || '미지정', amount: fallbackAmount }];

    const normalizedAllocations = rawAllocations
        .map(item => ({
            shelf: String(item?.shelf || req?.shelf || '미지정').trim() || '미지정',
            amount: Number(item?.amount),
        }))
        .filter(item => Number.isFinite(item.amount) && item.amount > 0);

    const historyEntries = normalizedAllocations.length > 0
        ? normalizedAllocations
        : [{
            shelf: String(req?.shelf || '미지정').trim() || '미지정',
            amount: Number.isFinite(fallbackAmount) && fallbackAmount > 0 ? fallbackAmount : 0,
        }];

    const historyGroupId = extraFields.historyGroupId || `${req?.id || 'REQ'}_${extraFields.processedAt || Date.now()}`;

    return historyEntries.map((allocation, index) => ({
        ...req,
        ...extraFields,
        id: extraFields.id || `${historyGroupId}_${index + 1}`,
        shelf: allocation.shelf,
        amount: allocation.amount,
        shelfAllocations: [{ shelf: allocation.shelf, amount: allocation.amount }],
        historyGroupId,
        splitHistoryIndex: index + 1,
        splitHistoryCount: historyEntries.length,
    }));
};


const expandHistoryEntries = (entries = []) => {
    if (!Array.isArray(entries)) return [];

    return entries.flatMap((entry, groupIndex) => {
        const rawAllocations = Array.isArray(entry?.shelfAllocations) && entry.shelfAllocations.length > 0
            ? entry.shelfAllocations
            : [{ shelf: entry?.shelf || '미지정', amount: Number(entry?.amount) }];

        const normalizedAllocations = rawAllocations
            .map((allocation) => ({
                shelf: String(allocation?.shelf || entry?.shelf || '미지정').trim() || '미지정',
                amount: Number(allocation?.amount),
            }))
            .filter((allocation) => Number.isFinite(allocation.amount) && allocation.amount > 0);

        if (normalizedAllocations.length === 0) {
            return [{
                ...entry,
                shelf: String(entry?.shelf || '미지정').trim() || '미지정',
                amount: Number(entry?.amount) || 0,
                splitHistoryIndex: entry?.splitHistoryIndex || 1,
                splitHistoryCount: entry?.splitHistoryCount || 1,
                historyRowExpanded: false,
            }];
        }

        const shouldExpand = normalizedAllocations.length > 1;
        const historyGroupId = entry?.historyGroupId || entry?.originalReqId || entry?.id || `history_${groupIndex}`;

        return normalizedAllocations.map((allocation, allocationIndex) => ({
            ...entry,
            id: shouldExpand ? `${entry?.id || historyGroupId}_${allocationIndex + 1}` : (entry?.id || `${historyGroupId}_${allocationIndex + 1}`),
            shelf: allocation.shelf,
            amount: allocation.amount,
            shelfAllocations: [{ shelf: allocation.shelf, amount: allocation.amount }],
            splitHistoryIndex: shouldExpand ? allocationIndex + 1 : (entry?.splitHistoryIndex || 1),
            splitHistoryCount: shouldExpand ? normalizedAllocations.length : (entry?.splitHistoryCount || 1),
            historyGroupId,
            historyRowExpanded: shouldExpand,
        }));
    });
};

const toEditableRequest = (req) => ({
    ...req,
    shelfAllocationRows: getEditableAllocationRows(req),
});


const HAZARD_TYPE_NORMALIZATION_MAP = {
    '특수인화물': '특수인화물',
    '1석유류비': '1석유류(비)',
    '1석유류수': '1석유류(수)',
    '알코올류': '알코올류',
    '2석유류비': '2석유류(비)',
    '2석유류수': '2석유류(수)',
    '3석유류비': '3석유류(비)',
    '3석유류수': '3석유류(수)',
    '4석유류': '4석유류',
    '동식물유': '동식물유',
    '특수가연물': '특수인화물',
    '유독물질': '유독물질',
    '산화성액체': '산화성액체',
    '해당없음': '해당없음',
    '비해당': '해당없음',
    '없음': '해당없음',
    'na': '해당없음',
    'n/a': '해당없음',
    '미지정': '미지정',
};

const normalizeChemicalType = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const compact = raw
        .replace(/[\s_]+/g, '')
        .replace(/[（\[]/g, '(')
        .replace(/[）\]]/g, ')')
        .replace(/\((비|수)\)/g, '$1')
        .replace(/[^가-힣a-zA-Z0-9/]/g, '')
        .toLowerCase();
    return HAZARD_TYPE_NORMALIZATION_MAP[compact] || raw;
};

const getResolvedChemicalType = (item, chemicalCatalog = []) => {
    const chemical = chemicalCatalog.find(c => normalizeChemicalKey(c.name) === normalizeChemicalKey(item?.chemicalName));
    return normalizeChemicalType(item?.chemType || item?.type || chemical?.type || '') || '미지정';
};

const getManufacturerName = (value) => typeof value === 'object'
    ? String(value?.name || '').trim()
    : String(value || '').trim();

const INVENTORY_EDIT_FIELD_LABELS = {
    storage: '저장소',
    labName: '실험실',
    shelf: '선반',
    chemicalName: '물질명',
    manufacturer: '제조사',
    chemType: '성상',
    amount: '수량',
    unit: '단위',
};

const getInventoryChangeSummary = (before = {}, after = {}) => {
    const normalizeValue = (key, value) => {
        if (key === 'amount') {
            const num = Number(value);
            return Number.isFinite(num) ? String(num) : '';
        }
        if (key === 'manufacturer') {
            return normalizeChemicalKey(getManufacturerName(value));
        }
        if (key === 'chemType') {
            return normalizeChemicalKey(normalizeChemicalType(value));
        }
        return normalizeChemicalKey(value);
    };

    return Object.entries(INVENTORY_EDIT_FIELD_LABELS)
        .filter(([key]) => normalizeValue(key, before?.[key]) !== normalizeValue(key, after?.[key]))
        .map(([, label]) => label);
};

const hasDuplicateInventoryRecord = (inventoryList, draft, currentId) => {
    const normalizedDraft = {
        storage: normalizeChemicalKey(draft?.storage),
        labName: normalizeChemicalKey(draft?.labName),
        shelf: normalizeChemicalKey(draft?.shelf || '미지정'),
        chemicalName: normalizeChemicalKey(draft?.chemicalName),
        manufacturer: normalizeChemicalKey(getManufacturerName(draft?.manufacturer)),
        unit: normalizeChemicalKey(draft?.unit || 'L'),
        chemType: normalizeChemicalKey(normalizeChemicalType(draft?.chemType || draft?.type || '미지정')),
    };

    return inventoryList.some((item) => item.id !== currentId && (
        normalizeChemicalKey(item.storage) === normalizedDraft.storage &&
        normalizeChemicalKey(item.labName) === normalizedDraft.labName &&
        normalizeChemicalKey(item.shelf || '미지정') === normalizedDraft.shelf &&
        normalizeChemicalKey(item.chemicalName) === normalizedDraft.chemicalName &&
        normalizeChemicalKey(getManufacturerName(item.manufacturer)) === normalizedDraft.manufacturer &&
        normalizeChemicalKey(item.unit || 'L') === normalizedDraft.unit &&
        normalizeChemicalKey(normalizeChemicalType(item.chemType || item.type || '미지정')) === normalizedDraft.chemType
    ));
};

const formatAdminDateTime = (value) => {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleString('ko-KR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
};

// 수량 표시 헬퍼: "8.5L" 또는 병/캔 정보가 있으면 "8.5L (2병 + 0.5L)"
// ※ 예전에는 저장된 bottleCount(입고 당시 병 수)를 우선 표시해서, 추가 반입·반출 후 병 수가 실제와 달라지는 문제가 있었습니다.
const formatBottleDisplay = (amount, unit, bottleSize, bottleUnit, _bottleCount, isAdmin = false) => {
    const qtyText = `${formatQty(amount)}${unit || 'L'}`;
    if (isAdmin) return qtyText;
    const bottleText = formatBottleText(amount, unit, bottleSize, bottleUnit);
    return bottleText ? `${qtyText} (${bottleText})` : qtyText;
};

const downloadCSV = (content, filename) => {
    // ✅ Blob 방식으로 교체 (대용량 파일에서 encodeURI URL 길이 제한 문제 해결)
    const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
};


const csvEscapeText = (value) => {
    const normalized = String(value ?? '-').replace(/\r?\n/g, ' ').replace(/"/g, '""');
    return `"${normalized}"`;
};

const csvEscapeExcelText = (value) => {
    const normalized = String(value ?? '-').replace(/\r?\n/g, ' ').replace(/"/g, '""');
    return `="${normalized}"`;
};

const csvEscapeNumber = (value) => {
    const num = Number(value);
    return Number.isFinite(num) ? String(roundQty(num)) : '';
};

const EXPLANATION_COPY = {
    en: {
        label: 'English',
        title: 'Quick guide for international students',
        body: '1) Select storage and lab. 2) Search a chemical in English or Korean, or use a quick button. 3) Enter planned date and quantity. 4) Submit the request and check the status in My Requests.'
    },
    zh: {
        label: '中文',
        title: '留学生快速说明',
        body: '1）先选择储存地点和实验室。2）可用英文或韩文搜索物质，也可直接点击常用快捷按钮。3）填写计划日期和数量。4）提交后可在“申请现况”中查看进度。'
    }
};

// --- CSV/Excel 파싱 헬퍼 ---
const parseFileToRows = (file) => {
  return new Promise((resolve, reject) => {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'xlsx' || ext === 'xls') {
      // SheetJS를 동적으로 로드
      if (window.XLSX) {
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            const wb = window.XLSX.read(e.target.result, { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
            resolve(rows.slice(1).filter(r => r.some(c => String(c).trim())));
          } catch(err) { reject(err); }
        };
        reader.readAsArrayBuffer(file);
      } else {
        // SheetJS 로드
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
        script.onload = () => {
          const reader = new FileReader();
          reader.onload = (e) => {
            try {
              const wb = window.XLSX.read(e.target.result, { type: 'array' });
              const ws = wb.Sheets[wb.SheetNames[0]];
              const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
              resolve(rows.slice(1).filter(r => r.some(c => String(c).trim())));
            } catch(err) { reject(err); }
          };
          reader.readAsArrayBuffer(file);
        };
        script.onerror = () => reject(new Error('SheetJS 로드 실패'));
        document.head.appendChild(script);
      }
    } else {
      // CSV: UTF-8 먼저 시도, 실패시 EUC-KR
      const tryRead = (encoding) => {
        return new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = (e) => {
            const text = e.target.result;
            const lines = text.split(/\r?\n/).filter(l => l.trim()).slice(1);
            const rows = lines.map(line => {
              // 큰따옴표로 감싼 필드 처리
              const result = [];
              let cur = '', inQ = false;
              for (let i = 0; i < line.length; i++) {
                if (line[i] === '"') { inQ = !inQ; }
                else if (line[i] === ',' && !inQ) { result.push(cur.trim()); cur = ''; }
                else { cur += line[i]; }
              }
              result.push(cur.trim());
              return result;
            });
            res(rows.filter(r => r.some(c => c)));
          };
          reader.onerror = rej;
          reader.readAsText(file, encoding);
        });
      };
      tryRead('UTF-8').then(rows => {
        // 한글 깨짐 감지: 주요 문자가 깨졌는지 체크
        const flat = rows.flat().join('');
        const hasGarbled = /\ufffd|\u00ef\u00bb\u00bf/.test(flat) || 
                           // ✅ 중복 조건 제거: 한글 없고 non-ASCII 있으면 깨진 것으로 판단
                           (flat.length > 0 && /[\x80-\xff]/.test(flat) && !/[가-힣]/.test(flat));
        if (hasGarbled) {
          tryRead('EUC-KR').then(resolve).catch(() => resolve(rows));
        } else {
          resolve(rows);
        }
      }).catch(() => tryRead('EUC-KR').then(resolve).catch(reject));
    }
  });
};

// --- 허가량 데이터 ---
const LICENSED_SPECS = {
    '제1과학기술관': {
        '특수인화물': 200, '1석유류(비)': 1000, '1석유류(수)': 1000, '알코올류': 2600,
        '2석유류(비)': 1200, '2석유류(수)': 200, '3석유류(비)': 600, '3석유류(수)': 600,
        '4석유류': 600, '동식물유': 600, '유독물질': 0, '해당없음': 0
    },
    '제1공학관': { 
        '특수인화물': 200, '1석유류(비)': 1000, '1석유류(수)': 1000, '알코올류': 2500,
        '2석유류(비)': 500, '2석유류(수)': 500, '3석유류(비)': 500, '3석유류(수)': 500,
        '4석유류': 500, '동식물유': 500, '유독물질': 0, '해당없음': 0
    },
    '동물실험동': { 
        '특수인화물': 200, '1석유류(비)': 1000, '1석유류(수)': 1000, '알코올류': 2500,
        '2석유류(비)': 1500, '2석유류(수)': 500, '3석유류(비)': 100, '3석유류(수)': 100,
        '4석유류': 100, '동식물유': 100, '유독물질': 0, '해당없음': 0
    }
};

// --- 초기 시딩 데이터 ---
const SEED_LABS = [
  { name: '사회교육원 행정팀', loc: '골프연습장', ext: '5845', storage: '제1과학기술관' },
];

const SEED_CHEMICALS = [
  { cas: '67-64-1', name: 'Acetone', type: '1석유류(수)' },
];

const SEED_MANUFACTURERS = [
    { name: '삼전순약공업' }
];


export default function App() {
  // --- States ---
  const [firebaseInitialized, setFirebaseInitialized] = useState(false);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [appId] = useState('lab-safety-v1');
  const [db, setDb] = useState(null);
  const [auth, setAuth] = useState(null);
  const [user, setUser] = useState(null);
  // Firestore 경로 헬퍼: artifacts/{appId}/public/data/{컬렉션}
  const colRef = (name) => collection(db, 'artifacts', appId, 'public', 'data', name);
  const docRef = (name, id) => doc(db, 'artifacts', appId, 'public', 'data', name, id);

  const [currentUser, setCurrentUser] = useState(null); 
  const [activeTab, setActiveTab] = useState('dashboard');
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [adminEmailInput, setAdminEmailInput] = useState(() => {
    try { return window.localStorage.getItem('hazmat_admin_email') || ''; } catch { return ''; }
  });
  const [isAdminLoggingIn, setIsAdminLoggingIn] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [modal, setModal] = useState({ isOpen: false, type: 'info', title: '', message: '', onConfirm: null });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [labs, setLabs] = useState([]);
  const [chemicals, setChemicals] = useState([]);
  const [manufacturers, setManufacturers] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [requests, setRequests] = useState([]);
  const [history, setHistory] = useState([]);

  const [historyFilter, setHistoryFilter] = useState({ startDate: getDateDaysAgoString(HISTORY_DEFAULT_LOOKBACK_DAYS), endDate: '', storage: 'All', type: 'All' });
  const [selectedLabDetail, setSelectedLabDetail] = useState(null); 
  const [masterSubTab, setMasterSubTab] = useState('labs'); 
  const [dashboardTab, setDashboardTab] = useState('제1과학기술관');

  const [masterAddModal, setMasterAddModal] = useState({ isOpen: false, type: '' });
  const [newLabData, setNewLabData] = useState({ name: '', loc: '', ext: '', storage: '제1공학관' });
  const [newChemData, setNewChemData] = useState({ cas: '', name: '', type: '1석유류(비)' });
  const [newManufacturer, setNewManufacturer] = useState('');

  const [requestForm, setRequestForm] = useState({ type: 'IN', actionDate: getTodayString(), labName: '', storage: '', ext: '', chemicalName: '', amount: '', unit: 'L', manufacturer: '', bottleSize: 0, bottleUnit: '', bottleCount: '', directSize: '', directUnit: '병', directCount: '' });
  // ── 내 실험실 기억하기: 로그인 없이 "이 기기(브라우저)"에 마지막으로 고른 저장소·실험실을 저장 ──
  const MY_LAB_STORAGE_KEY = 'hazmat_my_lab';
  const [myLab, setMyLab] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('hazmat_my_lab') || 'null');
      return saved && saved.storage && saved.labName ? { storage: String(saved.storage), labName: String(saved.labName) } : null;
    } catch { return null; }
  });
  const saveMyLab = useCallback((storage, labName) => {
    const next = storage && labName ? { storage, labName } : null;
    setMyLab(next);
    try {
      if (next) window.localStorage.setItem(MY_LAB_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(MY_LAB_STORAGE_KEY);
    } catch { /* 저장 실패(시크릿 모드 등)는 무시 */ }
  }, []);
  const [isChemDropdownOpen, setIsChemDropdownOpen] = useState(false);
  const [isEditChemDropdownOpen, setIsEditChemDropdownOpen] = useState(false);
  const [editingRequest, setEditingRequest] = useState(null); // 승인화면 편집 모달용

  // ── 공지사항 상태 ──
  const [notices, setNotices] = useState([]);
  const [noticeForm, setNoticeForm] = useState({ title: '', content: '', important: false });

  // ── 승인 탭 상태 (훅 위반 수정: renderApprovalScreen 내부에서 이동) ──
  const [approvalViewTab, setApprovalViewTab] = useState('pending');
  const [approvalQuickFilter, setApprovalQuickFilter] = useState('all');
  const [processingRequestIds, setProcessingRequestIds] = useState(() => new Set());
  const lastActionAtRef = useRef(new Map()); // 모바일 ghost click 차단용 (최소 간격 600ms)
  const GHOST_CLICK_GUARD_MS = 600;
  const [uiLang, setUiLang] = useState('en');

  const [invFilter, setInvFilter] = useState({ storage: 'All', labName: 'All', manufacturer: 'All', chemicalName: '', chemType: 'All' }); // 재고 현황 조회 필터
  const [invSort, setInvSort] = useState({ key: 'storage', dir: 'asc' }); // 재고 현황 정렬
  const [invEditModal, setInvEditModal] = useState(null); // 재고 병/캔 단위 편집 모달
  const [inventoryEditModal, setInventoryEditModal] = useState(null); // 재고 기본 정보 수정 모달
  const [inventoryAdjustModal, setInventoryAdjustModal] = useState(null); // 재고 불일치 즉시 보정 모달
  const [shelfMoveModal, setShelfMoveModal] = useState(null); // 선반 이동 모달
  const [showForeignHelp, setShowForeignHelp] = useState(false); // 외국인 학생 도움말 (기본 접힘)
  const [ledgerModal, setLedgerModal] = useState(null); // 반출입 대장 인쇄
  // 월간 점검·보고
  const [inspectionTab, setInspectionTab] = useState('check');
  const [inspectionStorage, setInspectionStorage] = useState(STORAGE_NAMES[1] || STORAGE_NAMES[0]);
  const [inspectionMarks, setInspectionMarks] = useState({});
  const [inspectionOnlyUnchecked, setInspectionOnlyUnchecked] = useState(false);
  const [reportRange, setReportRange] = useState(() => ({ from: `${getTodayString().slice(0, 8)}01`, to: getTodayString() }));
  const [periodReport, setPeriodReport] = useState(null);
  const [isReportLoading, setIsReportLoading] = useState(false);
  const [recentSubmissions, setRecentSubmissions] = useState([]); // 이번 접속에서 방금 신청한 내역 (캘린더 추가용)
  const [invExportIncludeSummary, setInvExportIncludeSummary] = useState(true); // CSV 요약 포함 여부
  // ✅ 물질명 검색 debounce: 매 키 입력마다 전체 배열 순회를 방지
  const [chemNameDebounced, setChemNameDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setChemNameDebounced(invFilter.chemicalName), 200);
    return () => clearTimeout(timer);
  }, [invFilter.chemicalName]);
  const legacyCleanupRef = useRef({ requests: 'idle', history: 'idle' });
  const requestFetchMetaRef = useRef({ scope: '', fetchedAt: 0 });
  const historyFetchMetaRef = useRef({ scope: '', fetchedAt: 0 });
  const adminActivityRef = useRef(Date.now());
  const staticDataLoadedRef = useRef(false);
  const noticesLoadedRef = useRef(false);
  const requestActionLocksRef = useRef(new Set());
  const [isRealtimePaused, setIsRealtimePaused] = useState(false);
  const [networkState, setNetworkState] = useState(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online');
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [isRequestsLoading, setIsRequestsLoading] = useState(false);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const shouldLockScroll = Boolean(
      inventoryEditModal ||
      inventoryAdjustModal ||
      shelfMoveModal ||
      ledgerModal ||
      invEditModal ||
      selectedLabDetail ||
      editingRequest ||
      modal.isOpen ||
      showPasswordModal ||
      masterAddModal.isOpen
    );
    if (!shouldLockScroll) return undefined;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [editingRequest, invEditModal, inventoryAdjustModal, inventoryEditModal, masterAddModal.isOpen, modal.isOpen, ledgerModal, selectedLabDetail, shelfMoveModal, showPasswordModal]);

  const stripSensitiveRequestFields = useCallback((item) => {
    if (!item) return item;
    const { signature: _signature, requestorName: _requestorName, ...rest } = item;
    return rest;
  }, []);

  const findChemicalByAnyName = useCallback((value) => {
    const key = normalizeChemicalKey(value);
    if (!key) return null;
    return chemicals.find((chemical) => buildChemicalAliases(chemical.name).some(alias => normalizeChemicalKey(alias) === key)) || null;
  }, [chemicals]);

  const requestStatusSummary = useMemo(() => {
    const summary = { pendingReqs: [], approvedCount: 0, rejectedCount: 0 };
    requests.forEach((req) => {
      if (req?.status === 'PENDING') summary.pendingReqs.push(req);
      else if (req?.status === 'APPROVED') summary.approvedCount += 1;
      else if (req?.status === 'REJECTED') summary.rejectedCount += 1;
    });
    return {
      ...summary,
      pendingCount: summary.pendingReqs.length,
    };
  }, [requests]);

  const pendingRequestCompletenessSummary = useMemo(() => {
    const summary = { completeCount: 0, incompleteCount: 0, missingFieldCounts: {} };
    requestStatusSummary.pendingReqs.forEach((req) => {
      const completeness = getRequestCompleteness(req);
      if (completeness.isComplete) summary.completeCount += 1;
      else summary.incompleteCount += 1;
      completeness.missingFields.forEach((field) => {
        summary.missingFieldCounts[field] = (summary.missingFieldCounts[field] || 0) + 1;
      });
    });
    const topMissingField = Object.entries(summary.missingFieldCounts)
      .sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    return {
      ...summary,
      hasIncomplete: summary.incompleteCount > 0,
      topMissingField,
    };
  }, [requestStatusSummary.pendingReqs]);

  const chemicalInfoMap = useMemo(() => new Map(chemicals.map((chemical) => [String(chemical?.name || ''), chemical])), [chemicals]);

  const expandedHistoryEntries = useMemo(() => expandHistoryEntries(history)
    .filter((entry) => entry.status !== 'REJECTED')
    .sort((a, b) => {
      const dateCompare = String(b.actionDate || '').localeCompare(String(a.actionDate || ''));
      if (dateCompare !== 0) return dateCompare;
      return (Number(b.processedAt) || 0) - (Number(a.processedAt) || 0);
    }), [history]);

  const historyStorageOptions = useMemo(() => Array.from(new Set(history.map((item) => item.storage).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko')), [history]);

  const publicStatusStorageOptions = useMemo(() => Array.from(new Set(inventory.map((item) => item.storage).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko')), [inventory]);

  // 🔒 중복 승인 방어: UI 레벨 + ghost click 차단 + 상태 잠금을 한 곳에서 처리
  const beginRequestAction = useCallback((requestId) => {
    const key = String(requestId || '');
    if (!key) return { ok: false, reason: 'invalid' };
    const now = Date.now();
    const lastAt = lastActionAtRef.current.get(key) || 0;
    if (now - lastAt < GHOST_CLICK_GUARD_MS) {
      // 같은 버튼에서 600ms 이내 두 번 이상 눌림 → 모바일 ghost click 가능성 → 무시
      return { ok: false, reason: 'ghost' };
    }
    if (requestActionLocksRef.current.has(key)) {
      return { ok: false, reason: 'locked' };
    }
    lastActionAtRef.current.set(key, now);
    requestActionLocksRef.current.add(key);
    setProcessingRequestIds(prev => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    return { ok: true, key };
  }, []);

  const endRequestAction = useCallback((requestId) => {
    const key = String(requestId || '');
    if (!key) return;
    requestActionLocksRef.current.delete(key);
    setProcessingRequestIds(prev => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const invalidateLiveFetchCaches = useCallback(() => {
    requestFetchMetaRef.current = { scope: '', fetchedAt: 0 };
    historyFetchMetaRef.current = { scope: '', fetchedAt: 0 };
  }, []);

  const fetchHistoryDocIdsByOriginalReqId = useCallback(async (originalReqId) => {
    const ids = new Set(history.filter((item) => item.originalReqId === originalReqId).map((item) => item.id).filter(Boolean));
    if (!originalReqId || isDemoMode || !db || !user) return [...ids];

    const snapshot = await getDocs(query(
      colRef('history'),
      where('originalReqId', '==', originalReqId)
    ));
    snapshot.docs.forEach((docSnap) => ids.add(docSnap.id));
    return [...ids];
  }, [appId, db, history, isDemoMode, user]);

  const getSuggestedShelves = useCallback((storage, labName, keyword = '') => {
    if (!storage || !labName) return [];
    const pool = inventory
      .filter(item => item.storage === storage && item.labName === labName && item.shelf && item.shelf !== '미지정')
      .map(item => String(item.shelf).trim())
      .filter(Boolean);

    return Array.from(new Set(pool))
      .filter(shelf => matchesShelfKeyword(shelf, keyword))
      .sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }));
  }, [inventory]);

  const cleanupLegacyPersonalFields = useCallback(async (collectionName, items) => {
    // 데이터 정리(쓰기)는 관리자 권한이 필요하므로 관리자 로그인 상태에서만 실행
    if (isDemoMode || !db || !user || currentUser !== 'admin') return;

    const cleanupState = legacyCleanupRef.current[collectionName];
    if (cleanupState === 'running' || cleanupState === 'done') return;

    const targets = items.filter(item => item.signature !== undefined || item.requestorName !== undefined);
    if (targets.length === 0) {
      legacyCleanupRef.current[collectionName] = 'done';
      return;
    }

    legacyCleanupRef.current[collectionName] = 'running';
    try {
      for (let i = 0; i < targets.length; i += 400) {
        const batch = writeBatch(db);
        targets.slice(i, i + 400).forEach((item) => {
          const targetDocRef = docRef(collectionName, item.id);
          batch.update(targetDocRef, { signature: deleteField(), requestorName: deleteField() });
        });
        await batch.commit();
      }
    } catch (error) {
      legacyCleanupRef.current[collectionName] = 'idle';
      console.error(`[민감정보 정리 실패] ${collectionName}`, error);
      return;
    }

    legacyCleanupRef.current[collectionName] = 'done';
  }, [appId, currentUser, db, isDemoMode, user]);

  // --- 1. Firebase Setup ---
  useEffect(() => {
    const startDemoMode = () => {
        console.log("ℹ️ 데모 모드로 전환합니다.");
        setIsDemoMode(true);
        setFirebaseInitialized(true);
        setLabs(SEED_LABS.map((l, i) => ({ id: String(i), ...l })));
        setChemicals(SEED_CHEMICALS.map((c, i) => ({ id: String(i), ...c })));
        setManufacturers(SEED_MANUFACTURERS.map((m, i) => ({ id: String(i), name: m.name })));
    };

    if (!firebaseConfig.apiKey || firebaseConfig.apiKey.includes("여기에_API_KEY")) {
        startDemoMode();
        return;
    }

    try {
        const app = initializeApp(firebaseConfig);
        const authInstance = getAuth(app);
        const dbInstance = getFirestore(app);

        enableMultiTabIndexedDbPersistence(dbInstance).catch((error) => {
            if (!['failed-precondition', 'unimplemented'].includes(error?.code)) {
                console.warn('⚠️ Firestore 오프라인 캐시 설정 실패:', error);
            }
        });

        setAuth(authInstance);
        setDb(dbInstance);

        // 로그인된 계정이 없으면(첫 접속 · 관리자 로그아웃 직후) 익명 계정으로 자동 접속
        const unsubscribe = onAuthStateChanged(authInstance, (u) => {
            if (u) {
                setUser(u);
                setFirebaseInitialized(true);
                setIsDemoMode(false);
                return;
            }
            setUser(null);
            signInAnonymously(authInstance)
                .then(() => console.log("✅ Firebase 연결 성공"))
                .catch((error) => {
                    console.warn("⚠️ 서버 연결 실패 (데모 모드 실행):", error.code);
                    startDemoMode();
                });
        });
        return () => unsubscribe();
    } catch (error) {
        console.error("⚠️ Firebase 초기화 오류:", error);
        startDemoMode();
    }
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;

    const updateVisibility = () => setIsRealtimePaused(document.hidden);
    const handleOnline = () => setNetworkState('online');
    const handleOffline = () => setNetworkState('offline');

    updateVisibility();
    setNetworkState(window.navigator?.onLine === false ? 'offline' : 'online');

    document.addEventListener('visibilitychange', updateVisibility);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      document.removeEventListener('visibilitychange', updateVisibility);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const markDataSynced = useCallback(() => setLastSyncAt(Date.now()), []);
  const formatSyncTime = useCallback((value) => {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }, []);
  // ✅ 같은 id 공지는 한 번만 (실시간 연결과 저장 직후 화면 반영이 겹쳐 2개로 보이던 버그 수정)
  const sortNoticeItems = useCallback((items) => [...new Map(items.filter(Boolean).map(item => [String(item.id), item])).values()]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)), []);
  const sortLabsByName = useCallback((items) => [...items].sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'ko', { numeric: true })), []);
  const sortChemicalsByName = useCallback((items) => [...items].sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'ko', { numeric: true })), []);
  const normalizeManufacturerItems = useCallback((items) => items
    .map((item) => ({ id: item.id, name: getManufacturerName(item.name) }))
    .filter((item) => item.name)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })), []);

  const loadNoticesOnce = useCallback(async ({ force = false } = {}) => {
    if (isDemoMode || !user || !db || networkState === 'offline') return;
    if (noticesLoadedRef.current && !force) return;
    try {
      // 로그인 화면에는 최근 공지만 필요하므로 최신 N건만 읽음 (공지가 쌓여도 읽기 횟수 일정)
      const snapshot = await getDocs(query(colRef('notices'), orderBy('createdAt', 'desc'), limit(NOTICES_PUBLIC_LIMIT)));
      setNotices(sortNoticeItems(snapshot.docs.map(d => ({ ...d.data(), id: d.id }))));
      noticesLoadedRef.current = true;
      markDataSynced();
    } catch (error) {
      console.error('공지사항 1회 로드 실패', error);
    }
  }, [appId, db, isDemoMode, markDataSynced, networkState, sortNoticeItems, user]);

  // ──────────────────────────────────────────────────────────
  // 기초 데이터(실험실·물질·제조사) 캐시
  //  - 기초 데이터는 거의 바뀌지 않으므로 기기에 저장해 두고, 'meta/master' 문서의 version 이
  //    바뀌었을 때만 서버에서 다시 읽습니다. → 접속할 때마다 수백 건 읽던 것이 1건으로 줄어듦
  //  - 관리자가 기초 데이터를 바꾸면 bumpMasterVersion() 으로 version 을 갱신합니다.
  // ──────────────────────────────────────────────────────────
  const masterCacheKey = `hazmat_master_cache_${appId}`;
  const applyMasterData = useCallback(({ labs: labsData = [], chemicals: chemicalsData = [], manufacturers: manufacturersData = [] }) => {
    setLabs(sortLabsByName(labsData));
    setChemicals(sortChemicalsByName(chemicalsData));
    setManufacturers(normalizeManufacturerItems(manufacturersData));
  }, [normalizeManufacturerItems, sortChemicalsByName, sortLabsByName]);

  const bumpMasterVersion = useCallback(async () => {
    if (isDemoMode || !db) return;
    try {
      await setDoc(docRef('meta', 'master'), { version: Date.now() });
      window.localStorage.removeItem(masterCacheKey);
    } catch (error) {
      console.error('기초 데이터 버전 갱신 실패', error);
    }
  }, [appId, db, isDemoMode, masterCacheKey]);

  const loadStaticReferenceData = useCallback(async ({ force = false } = {}) => {
    if (isDemoMode || !user || !db || !currentUser || networkState === 'offline') return;
    if (staticDataLoadedRef.current && !force) return;

    const readCollectionOnce = async (name, seedData = []) => {
      const ref = colRef(name);
      let snapshot = await getDocs(ref);
      let data = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      if (currentUser === 'admin' && data.length === 0 && seedData.length > 0 && !snapshot.metadata.fromCache) {
        const batch = writeBatch(db);
        seedData.forEach(item => batch.set(doc(ref), item));
        await batch.commit();
        snapshot = await getDocs(ref);
        data = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      }
      return data;
    };

    try {
      // 1) 서버의 기초 데이터 버전 확인 (읽기 1건)
      let remoteVersion = null;
      try {
        const metaSnap = await getDoc(docRef('meta', 'master'));
        remoteVersion = metaSnap.exists() ? metaSnap.data()?.version || null : null;
      } catch (error) {
        console.warn('기초 데이터 버전 확인 실패 (전체 다시 읽기)', error?.code);
      }

      // 2) 기기에 저장된 데이터가 같은 버전이면 그대로 사용 (추가 읽기 없음)
      if (!force && remoteVersion) {
        try {
          const cached = JSON.parse(window.localStorage.getItem(masterCacheKey) || 'null');
          if (cached && cached.version === remoteVersion && Array.isArray(cached.labs)) {
            applyMasterData(cached);
            staticDataLoadedRef.current = true;
            markDataSynced();
            return;
          }
        } catch { /* 캐시가 깨졌으면 아래에서 새로 읽음 */ }
      }

      // 3) 서버에서 새로 읽기
      const [labsData, chemicalsData, manufacturersData] = await Promise.all([
        readCollectionOnce('labs', SEED_LABS),
        readCollectionOnce('chemicals', SEED_CHEMICALS),
        readCollectionOnce('manufacturers', SEED_MANUFACTURERS),
      ]);
      const loaded = { labs: labsData, chemicals: chemicalsData, manufacturers: manufacturersData };
      applyMasterData(loaded);

      // 버전 문서가 아직 없으면 관리자가 처음 접속할 때 만들어 둠
      let versionToCache = remoteVersion;
      if (!versionToCache && currentUser === 'admin') {
        versionToCache = Date.now();
        try { await setDoc(docRef('meta', 'master'), { version: versionToCache }); } catch (error) { versionToCache = null; console.warn('버전 문서 생성 실패', error?.code); }
      }
      if (versionToCache) {
        try { window.localStorage.setItem(masterCacheKey, JSON.stringify({ version: versionToCache, ...loaded })); } catch { /* 저장 공간 부족 등은 무시 */ }
      }
      staticDataLoadedRef.current = true;
      markDataSynced();
    } catch (error) {
      console.error('기초 데이터 1회 로드 실패', error);
    }
  }, [appId, applyMasterData, currentUser, db, isDemoMode, markDataSynced, masterCacheKey, networkState, user]);

  const mergeAndSortRequests = useCallback((groups) => {
    const merged = new Map();
    groups.flat().forEach((item) => {
      if (!item?.id) return;
      merged.set(String(item.id), stripSensitiveRequestFields(item));
    });
    return [...merged.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [stripSensitiveRequestFields]);

  const loadRequestsOnce = useCallback(async ({ force = false, includeRecent = true } = {}) => {
    if (isDemoMode || !user || !db || !currentUser || networkState === 'offline') return;

    const labScope = currentUser === 'user' ? (myLab ? `${myLab.storage}|${myLab.labName}` : '') : '';
    if (currentUser === 'user' && !labScope) {
      setRequests([]);
      return;
    }
    const scope = `${currentUser}:${labScope}:requests:${includeRecent ? 'recent' : 'pendingOnly'}`;
    if (!force && requestFetchMetaRef.current.scope === scope && (Date.now() - requestFetchMetaRef.current.fetchedAt) < REQUESTS_CACHE_TTL_MS) return;

    setIsRequestsLoading(true);
    try {
      const reqRef = colRef('requests');
      const toRows = (snapshot) => snapshot.docs.map(d => ({ ...d.data(), id: d.id }));

      if (currentUser === 'user') {
        // 연구원: 내 실험실 신청만 조회 (전체 실험실 신청을 읽지 않음)
        const recentCutoff = Date.now() - (REQUESTS_RECENT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
        const keep = (item) => item.storage === myLab.storage && (item.status === 'PENDING' || (item.createdAt || 0) >= recentCutoff);
        let rows;
        try {
          // 권장: Firestore 색인(requests: labName ↑, createdAt ↓)이 있으면 최근 N건만 읽음
          rows = toRows(await getDocs(query(reqRef, where('labName', '==', myLab.labName), orderBy('createdAt', 'desc'), limit(MY_LAB_REQUESTS_LIMIT))));
        } catch (error) {
          if (error?.code !== 'failed-precondition') throw error;
          // 색인이 없으면 실험실 이름으로만 조회 (색인 없이도 동작)
          console.info('ℹ️ requests 색인(labName ↑, createdAt ↓)을 만들면 읽기 횟수가 더 줄어듭니다.', error?.message);
          rows = toRows(await getDocs(query(reqRef, where('labName', '==', myLab.labName))));
        }
        setRequests(mergeAndSortRequests([rows.filter(keep)]));
      } else {
        const pendingPromise = getDocs(query(reqRef, where('status', '==', 'PENDING')));
        let pendingData = [];
        let recentData = [];
        if (includeRecent) {
          const recentCutoff = Date.now() - (REQUESTS_RECENT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
          const [pendingSnapshot, recentSnapshot] = await Promise.all([
            pendingPromise,
            getDocs(query(reqRef, where('createdAt', '>=', recentCutoff), orderBy('createdAt', 'desc'), limit(REQUESTS_RECENT_LIMIT))),
          ]);
          pendingData = toRows(pendingSnapshot);
          recentData = toRows(recentSnapshot);
        } else {
          pendingData = toRows(await pendingPromise);
        }
        cleanupLegacyPersonalFields('requests', [...pendingData, ...recentData]);
        setRequests((prev) => {
          const preservedRecent = includeRecent ? recentData : prev.filter((item) => item.status !== 'PENDING');
          return mergeAndSortRequests([pendingData, preservedRecent]);
        });
      }
      requestFetchMetaRef.current = { scope, fetchedAt: Date.now() };
      markDataSynced();
    } catch (error) {
      console.error('신청 목록 1회 로드 실패', error);
    } finally {
      setIsRequestsLoading(false);
    }
  }, [appId, cleanupLegacyPersonalFields, currentUser, db, isDemoMode, markDataSynced, mergeAndSortRequests, myLab, networkState, user]);

  const loadHistoryOnce = useCallback(async ({ force = false } = {}) => {
    if (isDemoMode || !user || !db || currentUser !== 'admin' || networkState === 'offline') return;

    const scope = JSON.stringify({ startDate: historyFilter.startDate || '', endDate: historyFilter.endDate || '' });
    if (!force && historyFetchMetaRef.current.scope === scope && (Date.now() - historyFetchMetaRef.current.fetchedAt) < HISTORY_CACHE_TTL_MS) return;

    setIsHistoryLoading(true);
    try {
      const constraints = [];
      if (historyFilter.startDate) {
        const startMs = new Date(`${historyFilter.startDate}T00:00:00`).getTime();
        if (Number.isFinite(startMs)) constraints.push(where('processedAt', '>=', startMs));
      }
      if (historyFilter.endDate) {
        const endMs = new Date(`${historyFilter.endDate}T23:59:59.999`).getTime();
        if (Number.isFinite(endMs)) constraints.push(where('processedAt', '<=', endMs));
      }
      constraints.push(orderBy('processedAt', 'desc'));
      constraints.push(limit(HISTORY_DEFAULT_LIMIT));

      const histRef = query(colRef('history'), ...constraints);
      const snapshot = await getDocs(histRef);
      const data = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      cleanupLegacyPersonalFields('history', data);
      setHistory(data.map(stripSensitiveRequestFields).sort((a, b) => (b.processedAt || 0) - (a.processedAt || 0)));
      historyFetchMetaRef.current = { scope, fetchedAt: Date.now() };
      markDataSynced();
    } catch (error) {
      console.error('기록 1회 로드 실패', error);
    } finally {
      setIsHistoryLoading(false);
    }
  }, [appId, cleanupLegacyPersonalFields, currentUser, db, historyFilter.endDate, historyFilter.startDate, isDemoMode, markDataSynced, networkState, stripSensitiveRequestFields, user]);

  // --- 2. Data Sync Effects ---
  // 💡 사용량 절약 원칙: 실시간 연결(onSnapshot)은 꼭 필요한 화면에서만, 필요한 범위만 연결합니다.
  //    탭을 옮겨도 같은 범위를 보고 있으면 연결을 끊었다 다시 맺지 않도록 '범위 키'로 관리합니다.
  useEffect(() => {
    loadNoticesOnce();
  }, [loadNoticesOnce]);

  useEffect(() => {
    if (!currentUser) return;
    loadStaticReferenceData();
  }, [currentUser, loadStaticReferenceData]);

  const isNoticesTabActive = currentUser === 'admin' && activeTab === 'notices';
  useEffect(() => {
    if (isDemoMode || !user || !db || !isNoticesTabActive) return;
    if (networkState === 'offline' || isRealtimePaused) return;

    const noticesQuery = query(colRef('notices'), orderBy('createdAt', 'desc'), limit(NOTICES_ADMIN_LIMIT));
    const unsubNotices = onSnapshot(noticesQuery, (snapshot) => {
      setNotices(sortNoticeItems(snapshot.docs.map(d => ({ ...d.data(), id: d.id }))));
      noticesLoadedRef.current = true;
      markDataSynced();
    });

    return () => unsubNotices();
  }, [appId, db, isDemoMode, isNoticesTabActive, isRealtimePaused, markDataSynced, networkState, sortNoticeItems, user]);

  const shouldRealtimeRequests = currentUser === 'admin' && ['approvals', 'dashboard'].includes(activeTab);
  const shouldIncludeRecentRequests = currentUser === 'admin' && activeTab === 'approvals' && approvalViewTab === 'all';
  const isMyRequestsTab = currentUser === 'user' && activeTab === 'my_requests';
  const myLabKey = myLab ? `${myLab.storage}|${myLab.labName}` : '';

  // 로그아웃 시 화면 데이터 정리
  useEffect(() => {
    if (isDemoMode || currentUser) return;
    setInventory([]);
    setRequests([]);
    setHistory([]);
    requestFetchMetaRef.current = { scope: '', fetchedAt: 0 };
    historyFetchMetaRef.current = { scope: '', fetchedAt: 0 };
  }, [currentUser, isDemoMode]);

  // 연구원: 신청 현황 화면을 열 때 '내 실험실' 신청만 1회 조회
  useEffect(() => {
    if (isDemoMode || !user || !db || !isMyRequestsTab) return;
    if (networkState === 'offline' || isRealtimePaused) return;
    loadRequestsOnce();
  }, [db, isDemoMode, isMyRequestsTab, isRealtimePaused, loadRequestsOnce, myLabKey, networkState, user]);

  // 관리자: 대시보드·승인 화면에서 '승인 대기' 신청만 실시간 연결 (두 화면을 오가도 연결 유지)
  useEffect(() => {
    if (isDemoMode || !user || !db || !shouldRealtimeRequests) return;
    if (networkState === 'offline' || isRealtimePaused) return;

    const pendingQuery = query(colRef('requests'), where('status', '==', 'PENDING'));
    const unsubReq = onSnapshot(pendingQuery, (snapshot) => {
      const pendingData = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      cleanupLegacyPersonalFields('requests', pendingData);
      setRequests(prev => mergeAndSortRequests([pendingData, prev.filter(item => item.status !== 'PENDING')]));
      markDataSynced();
    });

    return () => unsubReq();
  }, [appId, cleanupLegacyPersonalFields, db, isDemoMode, isRealtimePaused, markDataSynced, mergeAndSortRequests, networkState, shouldRealtimeRequests, user]);

  // 관리자: '전체 내역' 탭을 열 때만 최근 처리 내역을 1회 조회
  useEffect(() => {
    if (isDemoMode || !user || !db || !shouldIncludeRecentRequests) return;
    if (networkState === 'offline' || isRealtimePaused) return;
    loadRequestsOnce({ includeRecent: true });
  }, [db, isDemoMode, isRealtimePaused, loadRequestsOnce, networkState, shouldIncludeRecentRequests, user]);

  // 재고 실시간 연결 범위
  //  - 관리자(대시보드·재고·승인): 전체
  //  - 연구원 보관 현황 화면: 전체 / 연구원 신청서: 선택한 실험실 재고만 (읽기 횟수 크게 절약)
  const inventoryScopeKey = (() => {
    if (!currentUser) return '';
    if (currentUser === 'admin') return ['dashboard', 'admin_inventory', 'approvals', 'inspection'].includes(activeTab) ? 'all' : '';
    if (activeTab === 'public_status') return 'all';
    if (activeTab === 'request' && requestForm.storage && requestForm.labName) return `lab:${requestForm.storage}|${requestForm.labName}`;
    return '';
  })();

  useEffect(() => {
    if (isDemoMode || !user || !db || !inventoryScopeKey) return;
    if (networkState === 'offline' || isRealtimePaused) return;

    let invQuery = colRef('inventory');
    if (inventoryScopeKey.startsWith('lab:')) {
      const [storage, labName] = inventoryScopeKey.slice(4).split('|');
      invQuery = query(invQuery, where('storage', '==', storage), where('labName', '==', labName));
    }
    const unsubInv = onSnapshot(invQuery, (snapshot) => {
      setInventory(snapshot.docs.map(d => ({ ...d.data(), id: d.id })));
      markDataSynced();
    });

    return () => unsubInv();
  }, [appId, db, inventoryScopeKey, isDemoMode, isRealtimePaused, markDataSynced, networkState, user]);

  const isHistoryTab = currentUser === 'admin' && activeTab === 'history';
  useEffect(() => {
    if (isDemoMode || !user || !db || !isHistoryTab) return;
    if (networkState === 'offline' || isRealtimePaused) return;
    loadHistoryOnce();
  }, [db, isDemoMode, isHistoryTab, isRealtimePaused, loadHistoryOnce, networkState, user]);

  // --- Logic Helpers ---
  const showAlert = (title, message) => setModal({ isOpen: true, type: 'info', title, message, onConfirm: null });
  const showConfirm = (title, message, onConfirm) => setModal({ isOpen: true, type: 'confirm', title, message, onConfirm });
  const closeModal = () => setModal({ isOpen: false, type: 'info', title: '', message: '', onConfirm: null });

  const navigateTo = (tab) => {
      setActiveTab(tab);
      setIsMobileMenuOpen(false);
  };

  useEffect(() => {
      if (currentUser === 'admin' && activeTab === 'public_status') {
          setActiveTab('dashboard');
          return;
      }
      if (currentUser === 'user' && activeTab === 'dashboard') {
          setActiveTab('request');
      }
  }, [activeTab, currentUser]);

  // ── 로그아웃: 모든 UI 상태 초기화 ──
  const handleLogout = () => {
      // 관리자(이메일 계정)였다면 Firebase 에서도 로그아웃 → onAuthStateChanged 가 익명 계정으로 다시 접속
      if (auth && auth.currentUser && !auth.currentUser.isAnonymous) {
          signOut(auth).catch((error) => console.error('로그아웃 실패', error));
      }
      setCurrentUser(null);
      setShelfMoveModal(null);
      setRecentSubmissions([]);
      legacyCleanupRef.current = { requests: 'idle', history: 'idle' };
      requestFetchMetaRef.current = { scope: '', fetchedAt: 0 };
      historyFetchMetaRef.current = { scope: '', fetchedAt: 0 };
      staticDataLoadedRef.current = false;
      noticesLoadedRef.current = false;
      // 데모 모드는 화면 안에만 데이터가 있으므로 로그아웃해도 유지 (역할을 바꿔가며 둘러볼 수 있게)
      if (!isDemoMode) {
          setRequests([]);
          setHistory([]);
          setInventory([]);
      }
      setIsRequestsLoading(false);
      setIsHistoryLoading(false);
      setEditingRequest(null);
      setShowPasswordModal(false);
      setPasswordInput('');
      setActiveTab('dashboard');
      setIsMobileMenuOpen(false);
      setApprovalViewTab('pending');
      setUiLang('en');
      setHistoryFilter({ startDate: getDateDaysAgoString(HISTORY_DEFAULT_LOOKBACK_DAYS), endDate: '', storage: 'All', type: 'All' });
      setIsEditChemDropdownOpen(false);
      setInvFilter({ storage: 'All', labName: 'All', manufacturer: 'All', chemicalName: '', chemType: 'All' });
      setInvSort({ key: 'storage', dir: 'asc' });
      setInvEditModal(null);
      setInventoryEditModal(null);
      setInventoryAdjustModal(null);
      setIsSubmitting(false);
      setRequestForm({ type: 'IN', actionDate: getTodayString(), labName: '', storage: '', ext: '', chemicalName: '', amount: '', unit: 'L', manufacturer: '', bottleSize: 0, bottleUnit: '', bottleCount: '', directSize: '', directUnit: '병', directCount: '' });
  };

  useEffect(() => {
      if (currentUser !== 'admin') return;

      const markActivity = () => {
          adminActivityRef.current = Date.now();
      };

      markActivity();
      const events = ['click', 'keydown', 'mousemove', 'touchstart', 'scroll'];
      events.forEach(eventName => window.addEventListener(eventName, markActivity, { passive: true }));

      const timer = setInterval(() => {
          if (Date.now() - adminActivityRef.current >= 15 * 60 * 1000) {
              handleLogout();
              showAlert('보안 잠금', '관리자 세션이 15분 동안 비활성 상태여서 자동 로그아웃되었습니다. 다시 로그인해주세요.');
          }
      }, 30 * 1000);

      return () => {
          clearInterval(timer);
          events.forEach(eventName => window.removeEventListener(eventName, markActivity));
      };
  }, [currentUser]);

  useEffect(() => {
      if (!editingRequest) setIsEditChemDropdownOpen(false);
  }, [editingRequest]);

  // ── 관리자 로그인: 브루트포스 잠금 (5회 실패 → 30초 대기) ──
  const adminLoginAttemptsRef = useRef(0);
  const adminLockUntilRef = useRef(0);

  const handleAdminLogin = async () => {
      if (isAdminLoggingIn) return;
      const now = Date.now();
      if (now < adminLockUntilRef.current) {
          const remaining = Math.ceil((adminLockUntilRef.current - now) / 1000);
          showAlert("경고", `로그인 시도가 너무 많습니다. ${remaining}초 후 다시 시도해주세요.`);
          return;
      }

      const email = adminEmailInput.trim();
      const enterAdmin = () => {
          adminLoginAttemptsRef.current = 0;
          setCurrentUser('admin');
          navigateTo('dashboard');
          setShowPasswordModal(false);
          setPasswordInput('');
      };

      // 데모 모드(서버 미연결)에서는 저장되는 데이터가 없으므로 화면 확인용으로 바로 진입
      if (isDemoMode || !auth) {
          enterAdmin();
          return;
      }

      if (!email || !passwordInput) {
          showAlert("안내", "관리자 이메일과 비밀번호를 입력해주세요.");
          return;
      }

      setIsAdminLoggingIn(true);
      try {
          // 비밀번호는 앱 코드에 저장하지 않고 Firebase Authentication 이 서버에서 확인합니다.
          await signInWithEmailAndPassword(auth, email, passwordInput);
          try { window.localStorage.setItem('hazmat_admin_email', email); } catch { /* 저장 실패는 무시 */ }
          enterAdmin();
      } catch (error) {
          console.warn('관리자 로그인 실패', error?.code);
          adminLoginAttemptsRef.current += 1;
          if (adminLoginAttemptsRef.current >= 5) {
              adminLockUntilRef.current = Date.now() + 30_000;
              adminLoginAttemptsRef.current = 0;
              showAlert("경고", "로그인에 5회 실패했습니다. 30초 후 다시 시도해주세요.");
          } else if (error?.code === 'auth/network-request-failed') {
              showAlert("오류", "네트워크 연결을 확인해주세요.");
          } else if (error?.code === 'auth/too-many-requests') {
              showAlert("경고", "로그인 시도가 너무 많아 잠시 차단되었습니다. 잠시 후 다시 시도해주세요.");
          } else {
              showAlert("경고", `이메일 또는 비밀번호가 올바르지 않습니다. (${adminLoginAttemptsRef.current}/5)`);
          }
      } finally {
          setIsAdminLoggingIn(false);
      }
  };

  // 관리자 버튼: 이미 관리자 계정으로 로그인된 상태(새로고침 등)면 비밀번호 없이 바로 진입
  const handleAdminButton = () => {
      if (auth && auth.currentUser && !auth.currentUser.isAnonymous) {
          setCurrentUser('admin');
          navigateTo('dashboard');
          return;
      }
      setShowPasswordModal(true);
  };

  const handleUserEntry = () => {
      // 관리자 계정이 남아 있으면 로그아웃 후 익명으로 전환 (연구원 화면에 관리자 권한이 남지 않도록)
      if (auth && auth.currentUser && !auth.currentUser.isAnonymous) {
          signOut(auth).catch((error) => console.error('로그아웃 실패', error));
      }
      setCurrentUser('user');
      // 이 기기에 기억된 실험실이 있으면 신청서에 미리 채움
      if (myLab) {
          const lab = labs.find(l => l.name === myLab.labName && l.storage === myLab.storage);
          setRequestForm(prev => ({ ...prev, storage: myLab.storage, labName: myLab.labName, ext: lab ? lab.ext : '' }));
      }
      navigateTo('request');
  };

  const applyQuickChemical = (names = []) => {
      const candidates = (Array.isArray(names) ? names : [names]).filter(Boolean);
      const chem = candidates.map(candidate => findChemicalByAnyName(candidate)).find(Boolean) || null;
      const preferredLabel = getPreferredChemicalLabel(candidates[0] || chem?.name || '');

      setRequestForm(prev => ({
          ...prev,
          chemicalName: chem ? getPreferredChemicalLabel(chem.name) : (preferredLabel || prev.chemicalName),
          chemType: normalizeChemicalType(chem ? chem.type : prev.chemType) || prev.chemType,
          cas: chem ? chem.cas : prev.cas
      }));
      setIsChemDropdownOpen(false);
  };

  // --- CRUD Operations ---
  // 기억된 실험실이 기초 데이터에서 삭제·이름 변경됐으면 기억을 지우고, 내선번호를 채워 넣음
  useEffect(() => {
    if (currentUser !== 'user' || labs.length === 0 || !myLab) return;
    const lab = labs.find(l => l.name === myLab.labName && l.storage === myLab.storage);
    if (!lab) {
      saveMyLab(null, null);
      setRequestForm(prev => (prev.labName === myLab.labName && prev.storage === myLab.storage ? { ...prev, storage: '', labName: '', ext: '' } : prev));
      return;
    }
    setRequestForm(prev => (prev.labName === lab.name && prev.storage === lab.storage && !prev.ext ? { ...prev, ext: lab.ext } : prev));
  }, [currentUser, labs, myLab, saveMyLab]);

  // ──────────────────────────────────────────────────────────
  // 실험실별 보관 현황 (신청서에서 사용)
  // ──────────────────────────────────────────────────────────
  const resolveChemicalKey = useCallback((name) => normalizeChemicalKey(
    getPreferredChemicalLabel(findChemicalByAnyName(name)?.name || name)
  ), [findChemicalByAnyName]);

  // 선택한 저장소·실험실의 물질별 보관량 → [{ key, name, totals: {L, kg}, shelves, manufacturers, items }]
  const getLabStock = useCallback((storage, labName) => {
    if (!storage || !labName) return [];
    const groups = new Map();
    inventory
      .filter(item => item.storage === storage && item.labName === labName && Number(item.amount) > 0)
      .forEach(item => {
        const key = resolveChemicalKey(item.chemicalName);
        if (!groups.has(key)) groups.set(key, { key, name: item.chemicalName, items: [] });
        groups.get(key).items.push(item);
      });
    return [...groups.values()]
      .map(group => ({
        ...group,
        totals: sumByBaseUnit(group.items),
        shelves: Array.from(new Set(group.items.map(item => item.shelf || '미지정'))).sort((a, b) => a.localeCompare(b, 'ko', { numeric: true })),
        manufacturers: Array.from(new Set(group.items.map(item => getManufacturerName(item.manufacturer)).filter(Boolean))),
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
  }, [inventory, resolveChemicalKey]);

  // 반출 신청 가능 여부 → 문제가 없으면 null, 있으면 { reason, message }
  const checkOutRequestStock = (form) => {
    if (form.type !== 'OUT' || !form.storage || !form.labName || !form.chemicalName) return null;
    const stock = getLabStock(form.storage, form.labName).find(group => group.key === resolveChemicalKey(form.chemicalName));
    const unit = form.bottleSize > 0 ? 'L' : (form.unit || 'L');
    const { base } = getUnitInfo(unit);
    const available = roundQty(stock?.totals?.[base] || 0);
    if (!(available > 0)) {
      return { reason: 'none', available: 0, base, message: `${form.labName}에는 ${form.chemicalName} 보관 재고가 없어 반출 신청을 할 수 없습니다.\n실험실과 물질명이 맞는지 확인해주세요.` };
    }
    const requested = toBaseAmount(form.amount, unit);
    if (requested > available) {
      return { reason: 'over', available, base, message: `반출 수량(${formatQty(requested)}${base})이 ${form.labName}의 보관량(${formatQty(available)}${base})보다 많습니다.\n보관량 이하로 입력해주세요.` };
    }
    return null;
  };

  const submitRequest = async (keepForm = false) => {
    if (isSubmitting) return;
    if (!requestForm.labName || !requestForm.chemicalName || !requestForm.amount) {
      showAlert("안내", "필수 정보(저장소·실험실·물질명·수량)를 모두 입력해주세요."); return;
    }
    if (!requestForm.actionDate) {
      showAlert("안내", "반출입 예정일을 선택해주세요."); return;
    }

    // ✅ 반출(OUT) 신청: 선택한 실험실에 해당 물질이 없거나 수량이 부족하면 신청 자체를 막음
    const outCheck = checkOutRequestStock(requestForm);
    if (outCheck) {
      showAlert("반출 불가", outCheck.message);
      return;
    }
    const chem = findChemicalByAnyName(requestForm.chemicalName);
    // 프리셋(4L병/18L캔) 처리
    const presetCnt = requestForm.bottleSize > 0 ? Number(requestForm.bottleCount) : 0;
    const presetAmt = requestForm.bottleSize > 0 && presetCnt > 0
        ? String(requestForm.bottleSize * presetCnt) : null;
    // 직접입력(수량×갯수) 처리
    const directSz  = Number(requestForm.directSize) || 0;
    const directCnt = Number(requestForm.directCount) || 0;
    const directAmt = directSz > 0 && directCnt > 0 ? String(directSz * directCnt) : null;
    // 최종값 결정
    const finalAmt       = presetAmt || directAmt || requestForm.amount;
    const finalBotSz     = requestForm.bottleSize > 0 ? requestForm.bottleSize : directSz;
    const finalBotUnit   = requestForm.bottleSize > 0 ? requestForm.bottleUnit
                           : (directSz > 0 ? (requestForm.directUnit || '병') : '');
    const finalBotCount  = requestForm.bottleSize > 0 ? String(presetCnt)
                           : (directCnt > 0 ? String(directCnt) : '');
    const newRequest = { 
        createdAt: Date.now(), 
        status: 'PENDING', 
        date: getTodayString(), 
        actionDate: requestForm.actionDate || getTodayString(),
        shelf: '미지정', 
        chemType: normalizeChemicalType(chem ? chem.type : '미지정') || '미지정', 
        cas: chem ? chem.cas : '-',
        ...requestForm,
        chemicalName: chem ? getPreferredChemicalLabel(chem.name) : requestForm.chemicalName,
        // ✅ amount를 숫자로 통일 저장 (문자열/숫자 혼용 방지)
        amount: roundQty(parseFloat(finalAmt) || 0),
        bottleSize: roundQty(parseFloat(finalBotSz) || 0),
        // 신청한 기기(익명 계정) 표시 → 같은 기기에서만 대기 중 신청을 직접 취소할 수 있음
        createdBy: user?.uid || '',
        bottleUnit: finalBotUnit,
        bottleCount: finalBotCount ? String(finalBotCount) : ''
    };
    
    setIsSubmitting(true);
    try {
        if (isDemoMode) {
            setRequests([{...newRequest, id: Date.now()}, ...requests]);
        } else {
            await addDoc(colRef('requests'), newRequest);
        }
        saveMyLab(requestForm.storage, requestForm.labName);
        setRecentSubmissions(prev => [...prev, {
            id: `${Date.now()}_${prev.length}`,
            actionDate: newRequest.actionDate,
            storage: newRequest.storage,
            labName: newRequest.labName,
            type: newRequest.type,
            chemicalName: newRequest.chemicalName,
            amountText: `${formatQty(newRequest.amount)}${newRequest.unit || 'L'}`,
        }]);
        if (keepForm) {
            // 이어서 신청: 저장소·실험실·유형 유지, 물질/수량/제조사만 초기화
            setRequestForm(prev => ({ ...prev, chemicalName: '', amount: '', manufacturer: '', chemType: '', cas: '', unit: 'L', bottleSize: 0, bottleUnit: '', bottleCount: '', directSize: '', directUnit: '병', directCount: '' }));
            showAlert("성공", "신청이 완료되었습니다. 다음 물질을 신청해주세요.");
        } else {
            setRequestForm({ type: 'IN', actionDate: getTodayString(), labName: requestForm.labName, storage: requestForm.storage, ext: requestForm.ext, chemicalName: '', amount: '', unit: 'L', manufacturer: '', chemType: '', bottleSize: 0, bottleUnit: '', bottleCount: '', directSize: '', directUnit: '병', directCount: '' });
            navigateTo('my_requests');
        }
    } catch {
        showAlert("오류", "신청 중 오류가 발생했습니다.");
    } finally {
        setIsSubmitting(false);
    }
  };

  const approveRequest = async (req) => {
    if (!req?.id) return;
    
    const gate = beginRequestAction(req.id);
    if (!gate.ok) {
      if (gate.reason === 'locked') showAlert('안내', '이미 처리 중인 신청입니다. 잠시만 기다려주세요.');
      // ghost click (reason === 'ghost') 은 사용자에게 알리지 않고 조용히 무시
      return;
    }

    // ✅ 방어선 1: 클라이언트 상태가 이미 APPROVED 이면 즉시 중단
    if (req.status && req.status !== 'PENDING') {
      endRequestAction(req.id);
      showAlert('안내', `이미 ${req.status === 'APPROVED' ? '승인된' : '처리된'} 신청입니다.`);
      return;
    }

    try {
      const isCheckIn = req.type === 'IN';
      const targetAmount = roundQty(req.amount);
      const matchedChemical = findChemicalByAnyName(req.chemicalName);
      const preparedReq = {
        ...req,
        chemicalName: String(req.chemicalName || '').trim(),
        manufacturer: getManufacturerName(req.manufacturer),
        amount: targetAmount,
        unit: req.unit || 'L',
        chemType: normalizeChemicalType(req.chemType) || getResolvedChemicalType(req, chemicals) || normalizeChemicalType(matchedChemical?.type || '') || '미지정',
        cas: req.cas || matchedChemical?.cas || '-',
        shelf: req.shelf || '미지정',
      };

      if (!preparedReq.chemicalName) {
        showAlert('오류', '물질명을 입력해주세요.');
        return;
      }
      if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
        showAlert('오류', '승인할 수량이 올바르지 않습니다.');
        return;
      }

      const requested = getRequestedAllocations(preparedReq);
      const invalidLegacyLines = requested.invalidLines || [];
      const invalidRows = requested.invalidRows || [];
      if (invalidRows.length > 0 || invalidLegacyLines.length > 0) {
        const detail = invalidRows.length > 0
          ? `행 ${invalidRows.join(', ')}`
          : invalidLegacyLines.join(', ');
        showAlert('오류', `선반 분할 입력 형식이 올바르지 않습니다.
문제 항목: ${detail}`);
        return;
      }

      const manualAllocationsRaw = requested.allocations || [];
      if (manualAllocationsRaw.length > 0) {
        const allocationTotal = roundQty(manualAllocationsRaw.reduce((sum, item) => sum + Number(item.amount), 0));
        if (Math.abs(allocationTotal - targetAmount) > 0.0005) {
          showAlert('오류', `선반 분할 합계(${formatQty(allocationTotal)}${preparedReq.unit || 'L'})가 총 수량(${formatQty(targetAmount)}${preparedReq.unit || 'L'})과 다릅니다.`);
          return;
        }
      }

      // ✅ 단위 통일: mL → L, g → kg 로 환산해서 재고·기록에 저장 (단위가 섞여 합산되는 문제 방지)
      const { base: baseUnit, factor: unitFactor } = getUnitInfo(preparedReq.unit);
      const targetBase = roundQty(targetAmount * unitFactor);
      const manualAllocations = manualAllocationsRaw.map(item => ({ shelf: item.shelf, amount: roundQty(Number(item.amount) * unitFactor) }));
      const baseBottleSize = roundQty(Number(preparedReq.bottleSize || 0) * unitFactor);

      const chemKey = normalizeChemicalKey(preparedReq.chemicalName);
      const manufacturerKey = normalizeChemicalKey(preparedReq.manufacturer);
      const sameUnitFamily = (item) => getUnitInfo(item.unit).base === baseUnit;

      const baseInventory = inventory.map(item => ({ ...item, amount: roundQty(item.amount) }));
      let nextInventory = [...baseInventory];
      let resolvedAllocations = [];

      const addResolved = (shelf, amount) => {
        const normalizedShelf = shelf || '미지정';
        const existing = resolvedAllocations.find(item => item.shelf === normalizedShelf);
        if (existing) existing.amount = roundQty(existing.amount + Number(amount));
        else resolvedAllocations.push({ shelf: normalizedShelf, amount: roundQty(amount) });
      };

      if (isCheckIn) {
        resolvedAllocations = manualAllocations.length > 0
          ? manualAllocations.map(item => ({ ...item }))
          : [{ shelf: preparedReq.shelf || '미지정', amount: targetBase }];

        resolvedAllocations.forEach((allocation, index) => {
          const shelf = allocation.shelf || '미지정';
          const found = nextInventory.find(item =>
            item.storage === preparedReq.storage &&
            (item.shelf || '미지정') === shelf &&
            normalizeChemicalKey(item.chemicalName) === chemKey &&
            item.labName === preparedReq.labName &&
            normalizeChemicalKey(getManufacturerName(item.manufacturer)) === manufacturerKey &&
            sameUnitFamily(item)
          );
          if (found) {
            // 기존 행 단위(예: 예전 mL 행)에 맞춰 더함
            found.amount = roundQty(Number(found.amount) + Number(allocation.amount) / getUnitInfo(found.unit).factor);
          } else {
            nextInventory.push({
              id: `NEW_IN_${index}_${Date.now()}`,
              storage: preparedReq.storage,
              shelf,
              chemicalName: preparedReq.chemicalName,
              type: preparedReq.chemType,
              amount: roundQty(allocation.amount),
              unit: baseUnit,
              manufacturer: preparedReq.manufacturer,
              labName: preparedReq.labName,
              cas: preparedReq.cas || '-',
              bottleSize: baseBottleSize || 0,
              bottleUnit: preparedReq.bottleUnit || '',
            });
          }
        });
      } else {
        // ✅ 신청한 실험실의 재고에서만 출고 (예전에는 없으면 같은 저장소의 다른 실험실 재고를 차감했음)
        // ✅ 신청서의 제조사와 같은 재고를 먼저 사용
        const candidatePool = nextInventory
          .filter(item =>
            item.storage === preparedReq.storage &&
            normalizeChemicalKey(item.chemicalName) === chemKey &&
            item.labName === preparedReq.labName &&
            sameUnitFamily(item) &&
            Number(item.amount) > 0
          )
          .sort((a, b) => {
            if (manufacturerKey) {
              const aMatch = normalizeChemicalKey(getManufacturerName(a.manufacturer)) === manufacturerKey ? 0 : 1;
              const bMatch = normalizeChemicalKey(getManufacturerName(b.manufacturer)) === manufacturerKey ? 0 : 1;
              if (aMatch !== bMatch) return aMatch - bMatch;
            }
            return String(a.shelf || '').localeCompare(String(b.shelf || ''), 'ko', { numeric: true });
          });
        if (candidatePool.length === 0) {
          showAlert('실패', `${preparedReq.labName}에 출고할 ${preparedReq.chemicalName} 재고가 없습니다.
[저장소: ${preparedReq.storage}]

다른 실험실 재고는 자동으로 차감하지 않습니다. 실험실이 맞는지 확인해주세요.`);
          return;
        }

        const takeFrom = (items, amountBase, shelfLabel) => {
          let remaining = roundQty(amountBase);
          for (const item of items) {
            if (remaining <= 0) break;
            const itemFactor = getUnitInfo(item.unit).factor;
            const itemBase = roundQty(Number(item.amount) * itemFactor);
            const usable = roundQty(Math.min(itemBase, remaining));
            if (usable <= 0) continue;
            item.amount = roundQty(Number(item.amount) - usable / itemFactor);
            remaining = roundQty(remaining - usable);
            addResolved(shelfLabel || item.shelf || '미지정', usable);
          }
          return remaining;
        };

        if (manualAllocations.length > 0) {
          for (const allocation of manualAllocations) {
            const shelfMatches = candidatePool.filter(item => (item.shelf || '미지정') === (allocation.shelf || '미지정'));
            if (shelfMatches.length === 0) {
              showAlert('실패', `${allocation.shelf} 선반에 출고 가능한 재고가 없습니다.`);
              return;
            }
            const remainingOnShelf = takeFrom(shelfMatches, allocation.amount, allocation.shelf || '미지정');
            if (remainingOnShelf > 0) {
              showAlert('실패', `${allocation.shelf} 선반 재고가 부족합니다. (부족분 ${formatQty(remainingOnShelf)}${baseUnit})`);
              return;
            }
          }
        } else {
          const remaining = takeFrom(candidatePool, targetBase);
          if (remaining > 0) {
            showAlert('실패', `재고가 부족하여 출고할 수 없습니다. (부족분 ${formatQty(remaining)}${baseUnit})`);
            return;
          }
        }
        nextInventory = nextInventory.filter(item => Number(item.amount) > 0);
      }

      const normalizedReq = {
        ...preparedReq,
        amount: targetBase,
        unit: baseUnit,
        bottleSize: baseBottleSize,
        shelfAllocations: resolvedAllocations,
        shelf: resolvedAllocations.map(item => item.shelf).join(', ') || (preparedReq.shelf || '미지정'),
        inventoryLocked: false,
      };

      const processedAt = Date.now();
      const historyEntries = buildHistoryEntriesFromRequest(normalizedReq, {
        actionDate: preparedReq.actionDate || getTodayString(),
        status: 'APPROVED',
        cas: preparedReq.cas || '-',
        originalReqId: preparedReq.id,
        processedAt,
        inventoryUpdated: !preparedReq.inventoryLocked,
      });

      if (preparedReq.inventoryLocked) {
        if (isDemoMode) {
          setRequests(requests.map(r => r.id === preparedReq.id ? { ...r, ...normalizedReq, status: 'APPROVED', recycledAt: null, inventoryLocked: true } : r));
          setHistory([...historyEntries, ...history.filter(h => h.originalReqId !== preparedReq.id)]);
          invalidateLiveFetchCaches();
          showAlert('완료', '재고 변경 없이 승인 상태만 갱신했습니다.');
          return;
        }

        try {
          const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(preparedReq.id);
          const reqRef = docRef('requests', preparedReq.id);

          await runTransaction(db, async (tx) => {
            const snap = await tx.get(reqRef);
            if (!snap.exists()) throw new Error('REQUEST_NOT_FOUND');
            
            // 재고 유지 승인은 이미 APPROVED인 상태에서도 재실행이 가능해야 함 (recycle 후 재승인 포함)
            // 단, 동시에 두 번 들어오는 것은 막아야 하므로 processedAt 비교로 중복 commit 방지
            const prevProcessedAt = snap.data()?.processedAt || 0;
            if (prevProcessedAt === processedAt) {
              throw new Error('ALREADY_PROCESSED');
            }
            tx.update(reqRef, {
              status: 'APPROVED',
              amount: normalizedReq.amount,
              unit: normalizedReq.unit,
              bottleSize: normalizedReq.bottleSize || 0,
              shelf: normalizedReq.shelf,
              shelfAllocations: normalizedReq.shelfAllocations,
              recycledAt: deleteField(),
              processedAt,
            });
            historyDocIds.forEach((historyId) => {
              tx.delete(docRef('history', historyId));
            });
            historyEntries.forEach((entry) => {
              const histRef = doc(colRef('history'));
              const { id: _tempId, ...payload } = entry;
              tx.set(histRef, payload);
            });
          });

          setRequests(prev => prev.map(r => r.id === preparedReq.id ? { ...r, ...normalizedReq, status: 'APPROVED', recycledAt: null, inventoryLocked: true } : r));
          setHistory(prev => [...historyEntries, ...prev.filter(h => h.originalReqId !== preparedReq.id)]);
          invalidateLiveFetchCaches();
          showAlert('완료', '재고 변경 없이 승인 상태만 갱신했습니다.');
          return;
        } catch (e) {
          console.error(e);
          if (e?.message === 'ALREADY_PROCESSED') {
            showAlert('안내', '이미 처리된 신청입니다.');
          } else if (e?.message === 'REQUEST_NOT_FOUND') {
            showAlert('안내', '해당 신청이 이미 삭제되었습니다.');
          } else {
            showAlert('오류', '재승인 처리 중 문제가 발생했습니다.');
          }
          return;
        }
      }

      if (isDemoMode) {
        setInventory(nextInventory);
        setRequests(requests.map(r => r.id === preparedReq.id ? { ...r, ...normalizedReq, status: 'APPROVED', recycledAt: null } : r));
        setHistory([...historyEntries, ...history.filter(h => h.originalReqId !== preparedReq.id)]);
        invalidateLiveFetchCaches();
        showAlert('완료', '신청이 승인되고 재고/기록이 반영되었습니다.');
        return;
      }

      try {
        const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(preparedReq.id);
        const reqRef = docRef('requests', preparedReq.id);

        // ✅ 방어선 4: Firestore 트랜잭션으로 상태를 읽어서 PENDING일 때만 갱신
        // → 두 번째 호출이 여기까지 와도 트랜잭션이 '이미 APPROVED'를 감지하고 거부
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(reqRef);
          if (!snap.exists()) {
            throw new Error('REQUEST_NOT_FOUND');
          }
          const currentStatus = snap.data()?.status;
          if (currentStatus && currentStatus !== 'PENDING') {
            throw new Error('ALREADY_PROCESSED');
          }

          // 재고 업데이트 (기존 문서 차감/삭제)
          const nextMap = new Map(nextInventory.filter(item => !String(item.id).startsWith('NEW_IN_')).map(item => [String(item.id), roundQty(item.amount)]));
          const inventoryChanges = inventory
            .map((item) => ({
              item,
              currentAmount: roundQty(item.amount),
              newAmount: nextMap.has(String(item.id)) ? roundQty(nextMap.get(String(item.id))) : 0,
            }))
            .filter(({ currentAmount, newAmount }) => newAmount !== currentAmount);

          // ✅ 화면에 보이던 재고가 그사이 다른 곳(다른 탭·다른 관리자)에서 바뀌었으면 중단 → 덮어쓰기 방지
          const changeRefs = inventoryChanges.map(({ item }) => docRef('inventory', item.id));
          const changeSnaps = await Promise.all(changeRefs.map((ref) => tx.get(ref)));
          changeSnaps.forEach((invSnap, index) => {
            if (!invSnap.exists() || roundQty(invSnap.data()?.amount) !== inventoryChanges[index].currentAmount) {
              throw new Error('STALE_INVENTORY');
            }
          });

          inventoryChanges.forEach(({ newAmount }, index) => {
            if (newAmount <= 0) tx.delete(changeRefs[index]);
            else tx.update(changeRefs[index], { amount: newAmount });
          });

          // 새 재고 문서 (반입의 경우)
          nextInventory.filter(item => String(item.id).startsWith('NEW_IN_')).forEach((item) => {
            const targetDocRef = doc(colRef('inventory'));
            tx.set(targetDocRef, {
              storage: item.storage,
              shelf: item.shelf,
              chemicalName: item.chemicalName,
              type: item.type,
              amount: Number(item.amount),
              unit: item.unit,
              manufacturer: item.manufacturer,
              labName: item.labName,
              cas: item.cas || '-',
              bottleSize: item.bottleSize || 0,
              bottleUnit: item.bottleUnit || '',
            });
          });

          // 요청 상태를 APPROVED로 갱신 (트랜잭션 내부이므로 경쟁조건 없음)
          tx.update(reqRef, {
            status: 'APPROVED',
            amount: normalizedReq.amount,
            unit: normalizedReq.unit,
            bottleSize: normalizedReq.bottleSize || 0,
            shelf: normalizedReq.shelf,
            shelfAllocations: normalizedReq.shelfAllocations,
            recycledAt: deleteField(),
            inventoryLocked: deleteField(),
            processedAt,
          });

          // 기존 히스토리 삭제 + 새 히스토리 기록
          historyDocIds.forEach((historyId) => {
            tx.delete(docRef('history', historyId));
          });
          historyEntries.forEach((entry) => {
            const histRef = doc(colRef('history'));
            const { id: _tempId, ...payload } = entry;
            tx.set(histRef, payload);
          });
        });

        // 재고 화면은 실시간 연결이 서버 값으로 자동 갱신 (임시 id 행이 남지 않도록 직접 덮어쓰지 않음)
        setRequests(prev => prev.map(r => r.id === preparedReq.id ? { ...r, ...normalizedReq, status: 'APPROVED', recycledAt: null } : r));
        setHistory(prev => [...historyEntries, ...prev.filter(h => h.originalReqId !== preparedReq.id)]);
        invalidateLiveFetchCaches();
        showAlert('완료', '신청이 승인되고 재고/기록이 반영되었습니다.');
      } catch (e) {
        console.error(e);
        if (e?.message === 'STALE_INVENTORY') {
          showAlert('안내', '그사이 재고가 다른 곳에서 변경되었습니다. 화면이 최신 재고로 갱신되면 다시 승인해주세요.');
        } else if (e?.message === 'ALREADY_PROCESSED') {
          // 다른 탭 또는 직전 호출이 이미 승인 완료한 경우
          invalidateLiveFetchCaches();
          showAlert('안내', '이미 다른 요청으로 승인 처리된 신청입니다. 목록을 새로고침합니다.');
          loadRequestsOnce({ force: true, includeRecent: approvalViewTab === 'all' });
        } else if (e?.message === 'REQUEST_NOT_FOUND') {
          showAlert('안내', '해당 신청이 이미 삭제되었습니다.');
          loadRequestsOnce({ force: true, includeRecent: approvalViewTab === 'all' });
        } else {
          showAlert('오류', '처리 중 문제가 발생했습니다.');
        }
      }
    } finally {
      endRequestAction(req.id);
    }
  };

  const rejectRequest = async (id) => {
      const req = requests.find(r => r.id === id);
      if (!req) return;
      const gate = beginRequestAction(id);
      if (!gate.ok) {
          if (gate.reason === 'locked') showAlert('안내', '이미 처리 중인 신청입니다. 잠시만 기다려주세요.');
          return;
      }
      if (req.status && req.status !== 'PENDING') {
          endRequestAction(id);
          showAlert('안내', '이미 처리된 신청입니다.');
          return;
      }
      try {
          const processedAt = Date.now();
          const updatedRequest = {
              ...req,
              status: 'REJECTED',
              processedAt,
              actionDate: req.actionDate || getTodayString(),
              originalReqId: req.id,
          };
          if (isDemoMode) {
              setRequests(requests.map(r => r.id === id ? updatedRequest : r));
              setHistory(prev => prev.filter(h => h.originalReqId !== id && h.status !== 'REJECTED'));
              invalidateLiveFetchCaches();
              showAlert('완료', '신청이 반려 처리되었으며 반출입 기록에는 반영되지 않습니다.');
              return;
          }
          try {
              const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(id);
              const batch = writeBatch(db);
              batch.update(docRef('requests', id), {
                  status: 'REJECTED',
                  processedAt,
              });
              historyDocIds.forEach((historyId) => {
                  batch.delete(docRef('history', historyId));
              });
              await batch.commit();
              setRequests(prev => prev.map(r => r.id === id ? updatedRequest : r));
              setHistory(prev => prev.filter(h => h.originalReqId !== id && h.status !== 'REJECTED'));
              invalidateLiveFetchCaches();
              showAlert('완료', '신청이 반려 처리되었으며 반출입 기록에는 반영되지 않습니다.');
          } catch (e) {
              console.error(e);
              showAlert('오류', '반려 처리 실패');
          }
      } finally {
          endRequestAction(id);
      }
  };

  // 승인된 신청을 되돌릴 때의 재고 계산 (대기로 이동 · 완전 삭제 공용)
  // - 승인 당시 단위(req.unit)를 기준 단위로 환산한 뒤, 각 재고 행의 단위에 맞춰 더하거나 뺍니다.
  const buildRollbackInventory = (req) => {
      let nextInv = inventory.map(item => ({ ...item, amount: roundQty(item.amount) }));
      if (req.status !== 'APPROVED' || req.inventoryLocked) return nextInv;

      const reqFactor = getUnitInfo(req.unit).factor;
      const reqBase = getUnitInfo(req.unit).base;
      const chemKey = normalizeChemicalKey(req.chemicalName);
      const manufacturerKey = normalizeChemicalKey(getManufacturerName(req.manufacturer));
      const allocations = Array.isArray(req.shelfAllocations) && req.shelfAllocations.length > 0
          ? req.shelfAllocations
          : [{ shelf: req.shelf || '미지정', amount: Number(req.amount) }];

      allocations.forEach((allocation) => {
          const allocBase = roundQty(Number(allocation.amount) * reqFactor);
          const matches = (item) =>
              item.storage === req.storage &&
              (item.shelf || '미지정') === (allocation.shelf || '미지정') &&
              normalizeChemicalKey(item.chemicalName) === chemKey &&
              item.labName === req.labName &&
              getUnitInfo(item.unit).base === reqBase;

          if (req.type === 'IN') {
              // 반입 취소: 들어왔던 수량만큼 다시 뺌 (같은 제조사 행)
              let remaining = allocBase;
              nextInv = nextInv.map((item) => {
                  if (remaining <= 0 || !matches(item) || normalizeChemicalKey(getManufacturerName(item.manufacturer)) !== manufacturerKey) return item;
                  const itemFactor = getUnitInfo(item.unit).factor;
                  const usable = roundQty(Math.min(roundQty(item.amount * itemFactor), remaining));
                  remaining = roundQty(remaining - usable);
                  return { ...item, amount: roundQty(item.amount - usable / itemFactor) };
              }).filter(item => Number(item.amount) > 0);
          } else {
              // 반출 취소: 나갔던 수량을 다시 더함 (같은 제조사 행 우선)
              const candidates = nextInv
                  .map((item, index) => ({ item, index }))
                  .filter(({ item }) => matches(item))
                  .sort((a, b) => {
                      const aMatch = normalizeChemicalKey(getManufacturerName(a.item.manufacturer)) === manufacturerKey ? 0 : 1;
                      const bMatch = normalizeChemicalKey(getManufacturerName(b.item.manufacturer)) === manufacturerKey ? 0 : 1;
                      return aMatch - bMatch;
                  });
              if (candidates.length > 0) {
                  const { item, index } = candidates[0];
                  const itemFactor = getUnitInfo(item.unit).factor;
                  nextInv[index] = { ...item, amount: roundQty(Number(item.amount) + allocBase / itemFactor) };
              } else {
                  nextInv.push({
                      id: `ROLLBACK_${Date.now()}_${nextInv.length}`,
                      storage: req.storage,
                      shelf: allocation.shelf || '미지정',
                      chemicalName: req.chemicalName,
                      type: req.chemType || '미지정',
                      amount: allocBase,
                      unit: reqBase,
                      manufacturer: getManufacturerName(req.manufacturer),
                      labName: req.labName,
                      cas: req.cas || '-',
                      bottleSize: roundQty(Number(req.bottleSize || 0) * reqFactor),
                      bottleUnit: req.bottleUnit || '',
                  });
              }
          }
      });
      return nextInv;
  };

  const recycleRequestToPending = async (req) => {
      if (!req?.id) return;
      const requestActionKey = String(req.id);
      if (requestActionLocksRef.current.has(requestActionKey)) {
          showAlert('안내', '이미 처리 중인 신청입니다. 잠시만 기다려주세요.');
          return;
      }
      requestActionLocksRef.current.add(requestActionKey);
      try {
          const updated = {
              ...req,
              status: 'PENDING',
              inventoryLocked: false,
              recycledAt: Date.now()
          };
          delete updated.processedAt;

          const buildRolledBackInventory = () => buildRollbackInventory(req);

          const rolledBackInventory = buildRolledBackInventory();

          if (isDemoMode) {
              setInventory(rolledBackInventory);
              setRequests(prev => prev.map(r => r.id === req.id ? updated : r));
              setHistory(prev => prev.filter(h => h.originalReqId !== req.id));
              invalidateLiveFetchCaches();
              setEditingRequest(toEditableRequest(updated));
              setApprovalViewTab('pending');
              showAlert('완료', req.status === 'APPROVED' ? '재고를 롤백하고 승인 대기로 이동했습니다. 수정 후 다시 승인할 수 있습니다.' : '항목이 승인 대기로 이동되었습니다.');
              return;
          }

          try {
              const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(req.id);
              const batch = writeBatch(db);
              const nextMap = new Map(rolledBackInventory.filter(item => !String(item.id).startsWith('ROLLBACK_')).map(item => [String(item.id), Number(item.amount)]));

              inventory.forEach((item) => {
                  const currentAmount = roundQty(item.amount);
                  const newAmount = nextMap.has(String(item.id)) ? roundQty(nextMap.get(String(item.id))) : 0;
                  if (newAmount === currentAmount) return;
                  const targetDocRef = docRef('inventory', item.id);
                  if (newAmount <= 0) batch.delete(targetDocRef);
                  else batch.update(targetDocRef, { amount: newAmount });
              });

              rolledBackInventory.filter(item => String(item.id).startsWith('ROLLBACK_')).forEach((item) => {
                  const targetDocRef = doc(colRef('inventory'));
                  batch.set(targetDocRef, {
                      storage: item.storage,
                      shelf: item.shelf,
                      chemicalName: item.chemicalName,
                      type: item.type,
                      amount: Number(item.amount),
                      unit: item.unit,
                      manufacturer: item.manufacturer || '',
                      labName: item.labName,
                      cas: item.cas || '-'
                  });
              });

              batch.update(docRef('requests', req.id), {
                  status: 'PENDING',
                  recycledAt: updated.recycledAt,
                  processedAt: deleteField(),
                  inventoryLocked: deleteField()
              });

              historyDocIds.forEach((historyId) => {
                  batch.delete(docRef('history', historyId));
              });

              await batch.commit();
              // 재고 화면은 실시간 연결이 서버 값으로 자동 갱신 (임시 id 행이 남지 않도록 직접 덮어쓰지 않음)
              setRequests(prev => prev.map(r => r.id === req.id ? updated : r));
              setHistory(prev => prev.filter(h => h.originalReqId !== req.id));
              invalidateLiveFetchCaches();
              setEditingRequest(toEditableRequest(updated));
              setApprovalViewTab('pending');
              showAlert('완료', req.status === 'APPROVED' ? '재고를 롤백하고 승인 대기로 이동했습니다. 수정 후 다시 승인할 수 있습니다.' : '항목이 승인 대기로 이동되었습니다.');
          } catch (e) {
              console.error(e);
              showAlert('오류', '롤백 후 승인 대기로 이동하지 못했습니다.');
          }
      } finally {
          requestActionLocksRef.current.delete(requestActionKey);
      }
  };

  const handleDeleteRequest = (req, skipConfirm = false) => {
    if (currentUser !== 'admin') {
        showAlert('안내', '연구실 사용자는 신청 내역을 삭제할 수 없습니다. 관리자에게 요청해주세요.');
        return;
    }


    const buildDeletedInventory = () => buildRollbackInventory(req);

    const executePendingDelete = async () => {
        const nextRequests = requests.filter(r => r.id !== req.id);
        const nextHistory = history.filter(h => h.originalReqId !== req.id);

        if (isDemoMode) {
            setRequests(nextRequests);
            setHistory(nextHistory);
            showAlert('성공', '대기 중 신청이 삭제되었습니다.');
            return;
        }
        try {
            const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(req.id);
            const batch = writeBatch(db);
            batch.delete(docRef('requests', req.id));
            historyDocIds.forEach((historyId) => {
                batch.delete(docRef('history', historyId));
            });
            await batch.commit();
            setRequests(nextRequests);
            setHistory(nextHistory);
            invalidateLiveFetchCaches();
            showAlert('성공', '대기 중 신청이 삭제되었습니다.');
        } catch (e) {
            console.error(e);
            showAlert("오류", "삭제 실패");
        }
    };

    const executeApprovedDelete = async () => {
        const nextInventory = buildDeletedInventory();
        const nextRequests = requests.filter(r => r.id !== req.id);
        const nextHistory = history.filter(h => h.originalReqId !== req.id);

        if (isDemoMode) {
            setInventory(nextInventory.filter(item => Number(item.amount) > 0));
            setRequests(nextRequests);
            setHistory(nextHistory);
            showAlert("성공", "데이터가 롤백되어 삭제되었습니다. (데모 모드)");
            return;
        }
        try {
            const historyDocIds = await fetchHistoryDocIdsByOriginalReqId(req.id);
            const batch = writeBatch(db);
            if (req.status === 'APPROVED' && !req.inventoryLocked) {
                const nextMap = new Map(nextInventory.filter(item => !String(item.id).startsWith('ROLLBACK_')).map(item => [String(item.id), Number(item.amount)]));

                inventory.forEach((item) => {
                    const currentAmount = roundQty(item.amount);
                    const newAmount = nextMap.has(String(item.id)) ? roundQty(nextMap.get(String(item.id))) : 0;
                    if (newAmount === currentAmount) return;
                    const targetDocRef = docRef('inventory', item.id);
                    if (newAmount <= 0) batch.delete(targetDocRef);
                    else batch.update(targetDocRef, { amount: newAmount });
                });

                nextInventory.filter(item => String(item.id).startsWith('ROLLBACK_')).forEach(item => {
                    batch.set(doc(colRef('inventory')), {
                        storage: item.storage,
                        shelf: item.shelf || '미지정',
                        chemicalName: item.chemicalName,
                        type: item.type || '미지정',
                        amount: Number(item.amount),
                        unit: item.unit,
                        manufacturer: item.manufacturer || '',
                        labName: item.labName,
                        cas: item.cas || '-',
                    });
                });
            }

            batch.delete(docRef('requests', req.id));
            historyDocIds.forEach((historyId) => {
                batch.delete(docRef('history', historyId));
            });
            await batch.commit();
            // 재고 화면은 실시간 연결이 서버 값으로 자동 갱신 (임시 id 행이 남지 않도록 직접 덮어쓰지 않음)
            setRequests(nextRequests);
            setHistory(nextHistory);
            invalidateLiveFetchCaches();
            showAlert("성공", req.inventoryLocked ? "기록이 삭제되었습니다." : "데이터가 롤백되어 삭제되었습니다.");
        } catch (e) {
            console.error(e);
            showAlert("오류", "롤백 삭제 실패");
        }
    };

    if (req.status === 'PENDING') {
        if (skipConfirm) return executePendingDelete();
        showConfirm("삭제", "승인 전 신청 내역을 삭제하시겠습니까? (재고 변동 없음)", executePendingDelete);
    } else {
        if (skipConfirm) return executeApprovedDelete();
        showConfirm(
            "승인 내역 삭제 (롤백)",
            req.inventoryLocked
                ? "재고 유지 편집 모드 항목입니다. 재고 변동 없이 기록만 삭제됩니다. 계속하시겠습니까?"
                : "승인된 내역을 삭제하면 재고가 원래대로 복구됩니다. 진행하시겠습니까?",
            executeApprovedDelete
        );
    }
  };

  const handleSaveMasterData = async () => {
    try {
      if (masterAddModal.type === 'lab') {
          if (!newLabData.name) return showAlert("오류", "실험실명을 입력하세요.");
          if (isDemoMode) setLabs(prev => [...prev, { id: String(Date.now()), ...newLabData }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
          else {
              const targetDocRef = await addDoc(colRef('labs'), newLabData);
              setLabs(prev => [...prev, { id: targetDocRef.id, ...newLabData }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
              staticDataLoadedRef.current = true;
          }
          setNewLabData({ name: '', loc: '', ext: '', storage: '제1공학관' });
      } else if (masterAddModal.type === 'chemical') {
          if (!newChemData.name) return showAlert("오류", "물질명을 입력하세요.");
          if (isDemoMode) setChemicals(prev => [...prev, { id: String(Date.now()), ...newChemData }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
          else {
              const targetDocRef = await addDoc(colRef('chemicals'), newChemData);
              setChemicals(prev => [...prev, { id: targetDocRef.id, ...newChemData }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
              staticDataLoadedRef.current = true;
          }
          setNewChemData({ cas: '', name: '', type: '1석유류(비)' });
      } else if (masterAddModal.type === 'manufacturer') {
          const normalizedManufacturer = getManufacturerName(newManufacturer);
          if (!normalizedManufacturer) return showAlert("오류", "제조사명을 입력하세요.");
          if (manufacturers.some(m => normalizeChemicalKey(getManufacturerName(m)) === normalizeChemicalKey(normalizedManufacturer))) return showAlert("오류", "이미 존재합니다.");
          if (isDemoMode) setManufacturers(prev => [...prev, { id: String(Date.now()), name: normalizedManufacturer }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
          else {
              const targetDocRef = await addDoc(colRef('manufacturers'), { name: normalizedManufacturer });
              setManufacturers(prev => [...prev, { id: targetDocRef.id, name: normalizedManufacturer }].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko', { numeric: true })));
              staticDataLoadedRef.current = true;
          }
          setNewManufacturer('');
      }
      setMasterAddModal({ isOpen: false, type: '' });
      await bumpMasterVersion();
      showAlert("성공", "저장되었습니다.");
    } catch (e) {
      showAlert("오류", "저장 실패: " + e.message);
    }
  };

  const handleDeleteMasterData = (type, idOrValue) => {
      showConfirm("삭제", "정말 삭제하시겠습니까?", async () => {
          if (isDemoMode) {
              if (type === 'lab') setLabs(labs.filter(l => l.id !== idOrValue));
              if (type === 'chemical') setChemicals(chemicals.filter(c => c.id !== idOrValue));
              if (type === 'manufacturer') setManufacturers(manufacturers.filter(m => m.id !== idOrValue));
              showAlert("성공", "삭제되었습니다. (데모)");
              return;
          }
          try {
              const colName = type === 'lab' ? 'labs' : type === 'chemical' ? 'chemicals' : 'manufacturers';
              await deleteDoc(docRef(colName, idOrValue));
              if (type === 'lab') setLabs(prev => prev.filter(l => l.id !== idOrValue));
              if (type === 'chemical') setChemicals(prev => prev.filter(c => c.id !== idOrValue));
              if (type === 'manufacturer') setManufacturers(prev => prev.filter(m => m.id !== idOrValue));
              staticDataLoadedRef.current = true;
              await bumpMasterVersion();
              showAlert("성공", "삭제되었습니다.");
          } catch {
              showAlert("오류", "삭제 실패");
          }
      });
  };

  // --- 재고 병/캔 단위 편집 저장 ---
  const handleSaveInvBottleUnit = async () => {
    if (!invEditModal) return;
    const { id, bottleUnit } = invEditModal;
    const bottleSize = roundQty(invEditModal.bottleSize);
    if (isDemoMode) {
      setInventory(prev => prev.map(i => i.id === id ? { ...i, bottleSize: bottleSize || 0, bottleUnit: bottleUnit || '' } : i));
      setInvEditModal(null);
      showAlert("성공", "병/캔 단위 설정이 저장되었습니다.");
      return;
    }
    try {
      await updateDoc(docRef('inventory', id), {
        bottleSize: bottleSize || 0,
        bottleUnit: bottleUnit || ''
      });
      setInvEditModal(null);
      showAlert("성공", "병/캔 단위 설정이 저장되었습니다.");
    } catch (e) {
      showAlert("오류", "저장 실패: " + e.message);
    }
  };


  const openInventoryEditModal = (item) => {
    const matchedChemical = findChemicalByAnyName(item.chemicalName);
    setInventoryEditModal({
      ...item,
      storage: String(item.storage || '').trim(),
      labName: String(item.labName || '').trim(),
      shelf: item.shelf === '미지정' ? '' : String(item.shelf || '').trim(),
      chemicalName: getPreferredChemicalLabel(matchedChemical?.name || item.chemicalName || ''),
      chemType: normalizeChemicalType(item.chemType || item.type || matchedChemical?.type || '') || '미지정',
      manufacturer: getManufacturerName(item.manufacturer),
      amount: String(item.amount ?? ''),
      unit: String(item.unit || 'L').trim() || 'L',
      reason: '',
    });
  };

  const handleSaveInventoryRecordEdit = async () => {
    if (!inventoryEditModal || isSubmitting) return;

    const sourceItem = inventory.find(item => item.id === inventoryEditModal.id);
    if (!sourceItem) {
      showAlert('오류', '원본 재고 데이터를 찾을 수 없습니다.');
      return;
    }

    const matchedChemical = findChemicalByAnyName(inventoryEditModal.chemicalName);
    const normalizedAmount = roundQty(inventoryEditModal.amount);
    const normalizedStorage = String(inventoryEditModal.storage || '').trim();
    const normalizedLabName = String(inventoryEditModal.labName || '').trim();
    const normalizedShelf = String(inventoryEditModal.shelf || '').trim() || '미지정';
    const normalizedChemicalName = String(getPreferredChemicalLabel(matchedChemical?.name || inventoryEditModal.chemicalName || '')).trim();
    const normalizedManufacturer = getManufacturerName(inventoryEditModal.manufacturer);
    const normalizedUnit = String(inventoryEditModal.unit || 'L').trim() || 'L';
    const normalizedType = normalizeChemicalType(inventoryEditModal.chemType || matchedChemical?.type || sourceItem.chemType || sourceItem.type || '') || '미지정';
    const normalizedCas = String(matchedChemical?.cas || inventoryEditModal.cas || sourceItem.cas || '-').trim() || '-';
    const reason = String(inventoryEditModal.reason || '').trim();

    if (!normalizedStorage || !normalizedLabName || !normalizedChemicalName) {
      showAlert('오류', '저장소, 실험실, 물질명은 필수입니다.');
      return;
    }
    if (!Number.isFinite(Number(inventoryEditModal.amount)) || normalizedAmount < 0) {
      showAlert('오류', '수량은 0 이상의 숫자여야 합니다.');
      return;
    }
    if (!QTY_UNITS.includes(normalizedUnit)) {
      showAlert('오류', `단위는 ${QTY_UNITS.join(', ')} 중 하나여야 합니다.`);
      return;
    }

    const patch = {
      storage: normalizedStorage,
      labName: normalizedLabName,
      shelf: normalizedShelf,
      chemicalName: normalizedChemicalName,
      manufacturer: normalizedManufacturer,
      chemType: normalizedType,
      type: normalizedType,
      cas: normalizedCas,
      amount: normalizedAmount,
      unit: normalizedUnit,
      lastEditedAt: Date.now(),
      lastEditedBy: currentUser || 'admin',
      lastEditReason: reason || '재고 정보 정정',
    };

    const changedFields = getInventoryChangeSummary(sourceItem, patch);
    if (changedFields.length === 0) {
      showAlert('안내', '변경된 내용이 없습니다.');
      return;
    }
    if (!reason) {
      showAlert('오류', '재고 정보 수정 사유를 입력해주세요.');
      return;
    }
    if (hasDuplicateInventoryRecord(inventory, patch, inventoryEditModal.id)) {
      showAlert('중복 경고', '동일한 저장소/실험실/선반/물질/제조사 조합의 재고가 이미 있습니다. 중복 저장을 막기 위해 수정이 차단되었습니다.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (isDemoMode) {
        setInventory(prev => prev.map(item => item.id === inventoryEditModal.id ? { ...item, ...patch } : item));
      } else {
        await updateDoc(docRef('inventory', inventoryEditModal.id), patch);
        setInventory(prev => prev.map(item => item.id === inventoryEditModal.id ? { ...item, ...patch } : item));
      }

      setInventoryEditModal(null);
      showAlert('완료', `재고 정보를 수정했습니다. (${changedFields.join(', ')})`);
    } catch (e) {
      showAlert('오류', '재고 정보 수정 저장 실패: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // 재고 보정·선반 이동을 반출입 기록(history)에 남기기 위한 기록 항목
  const buildInventoryLogEntry = (item, extra = {}) => ({
    storage: item.storage || '',
    labName: item.labName || '',
    shelf: item.shelf || '미지정',
    chemicalName: item.chemicalName || '',
    chemType: getResolvedChemicalType(item, chemicals),
    cas: item.cas || '-',
    manufacturer: getManufacturerName(item.manufacturer),
    unit: item.unit || 'L',
    actionDate: getTodayString(),
    processedAt: Date.now(),
    status: 'DONE',
    processedBy: auth?.currentUser?.email || currentUser || 'admin',
    ...extra,
  });

  const openInventoryAdjustModal = (item) => {
    const currentAmount = roundQty(item.amount || 0);
    setInventoryAdjustModal({
      ...item,
      currentAmount,
      actualAmount: String(currentAmount),
      reason: '',
      chemType: getResolvedChemicalType(item, chemicals),
    });
  };

  const handleQuickInventoryAdjust = async () => {
    if (!inventoryAdjustModal || isSubmitting) return;

    const currentAmount = roundQty(inventoryAdjustModal.currentAmount ?? inventoryAdjustModal.amount ?? 0);
    const actualAmount = roundQty(inventoryAdjustModal.actualAmount);
    const normalizedType = normalizeChemicalType(inventoryAdjustModal.chemType) || getResolvedChemicalType(inventoryAdjustModal, chemicals);
    const delta = roundQty(actualAmount - currentAmount);
    const reason = String(inventoryAdjustModal.reason || '').trim();
    const unit = inventoryAdjustModal.unit || 'L';

    if (String(inventoryAdjustModal.actualAmount).trim() === '' || !Number.isFinite(Number(inventoryAdjustModal.actualAmount)) || actualAmount < 0) {
      showAlert('오류', '실재고 수량은 0 이상의 숫자여야 합니다.');
      return;
    }
    if (delta === 0) {
      showAlert('안내', '현재 재고와 같습니다. 변경할 내용이 없습니다.');
      return;
    }
    if (!reason) {
      showAlert('오류', '재고 변경 사유를 입력해주세요.');
      return;
    }

    const patch = {
      amount: actualAmount,
      type: normalizedType,
      chemType: normalizedType,
      lastAdjustedAt: Date.now(),
      lastAdjustedBy: auth?.currentUser?.email || currentUser || 'admin',
      lastAdjustedReason: reason,
      lastAdjustedDelta: delta,
    };
    // ✅ 보정 이력을 반출입 기록에 누적 (예전에는 '최근 1건'만 남고 덮어써졌음)
    const logEntry = buildInventoryLogEntry({ ...inventoryAdjustModal, chemType: normalizedType }, {
      type: 'ADJUST',
      amount: delta,
      beforeAmount: currentAmount,
      afterAmount: actualAmount,
      reason,
      inventoryId: inventoryAdjustModal.id,
    });

    setIsSubmitting(true);
    try {
      if (isDemoMode) {
        setHistory(prev => [{ ...logEntry, id: `ADJ_${Date.now()}` }, ...prev]);
      } else {
        const batch = writeBatch(db);
        batch.update(docRef('inventory', inventoryAdjustModal.id), patch);
        const histRef = doc(colRef('history'));
        batch.set(histRef, logEntry);
        await batch.commit();
        setHistory(prev => [{ ...logEntry, id: histRef.id }, ...prev]);
      }
      setInventory(prev => prev.map(item => item.id === inventoryAdjustModal.id ? { ...item, ...patch } : item));
      invalidateLiveFetchCaches();

      setInventoryAdjustModal(null);
      showAlert('완료', `재고를 ${formatQty(currentAmount)}${unit} → ${formatQty(actualAmount)}${unit}로 보정했습니다.\n보정 내역은 반출입 기록에도 남습니다.`);
    } catch (e) {
      showAlert('오류', '재고 보정 저장 실패: ' + e.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // ──────────────────────────────────────────────────────────
  // 선반 이동: 전체 또는 일부 수량을 다른 선반으로 옮김
  //  - 옮길 선반에 같은 물질(같은 실험실·제조사)이 있으면 자동으로 합침
  //  - 이동 내역은 반출입 기록에 '선반 이동'으로 남음
  // ──────────────────────────────────────────────────────────
  const findShelfMoveTarget = (item, targetShelf) => {
    const shelfKey = String(targetShelf || '').trim() || '미지정';
    return inventory.find(other =>
      other.id !== item.id &&
      other.storage === item.storage &&
      other.labName === item.labName &&
      (other.shelf || '미지정') === shelfKey &&
      normalizeChemicalKey(other.chemicalName) === normalizeChemicalKey(item.chemicalName) &&
      normalizeChemicalKey(getManufacturerName(other.manufacturer)) === normalizeChemicalKey(getManufacturerName(item.manufacturer)) &&
      getUnitInfo(other.unit).base === getUnitInfo(item.unit).base
    ) || null;
  };

  const openShelfMoveModal = (item) => {
    setShelfMoveModal({ item, targetShelf: '', moveAmount: String(roundQty(item.amount)), reason: '' });
  };

  const handleShelfMove = async () => {
    if (!shelfMoveModal || isSubmitting) return;
    const { item } = shelfMoveModal;
    const sourceShelf = item.shelf || '미지정';
    const targetShelf = String(shelfMoveModal.targetShelf || '').trim();
    const sourceAmount = roundQty(item.amount);
    const moveAmount = roundQty(shelfMoveModal.moveAmount);
    const unit = item.unit || 'L';
    const reason = String(shelfMoveModal.reason || '').trim();

    if (!targetShelf) {
      showAlert('안내', '옮길 선반을 입력해주세요.');
      return;
    }
    if (targetShelf === sourceShelf) {
      showAlert('안내', '현재 선반과 같은 선반입니다. 다른 선반을 입력해주세요.');
      return;
    }
    if (!(moveAmount > 0)) {
      showAlert('안내', '옮길 수량을 입력해주세요.');
      return;
    }
    if (moveAmount > sourceAmount) {
      showAlert('안내', `옮길 수량(${formatQty(moveAmount)}${unit})이 현재 재고(${formatQty(sourceAmount)}${unit})보다 많습니다.`);
      return;
    }

    const target = findShelfMoveTarget(item, targetShelf);
    const remainingSource = roundQty(sourceAmount - moveAmount);
    const moveForTarget = target
      ? roundQty(moveAmount * getUnitInfo(unit).factor / getUnitInfo(target.unit).factor)
      : moveAmount;
    const newTargetAmount = target ? roundQty(Number(target.amount) + moveForTarget) : moveAmount;

    const newRow = {
      storage: item.storage,
      labName: item.labName,
      shelf: targetShelf,
      chemicalName: item.chemicalName,
      type: item.type || item.chemType || getResolvedChemicalType(item, chemicals),
      chemType: item.chemType || item.type || getResolvedChemicalType(item, chemicals),
      cas: item.cas || '-',
      manufacturer: getManufacturerName(item.manufacturer),
      amount: moveAmount,
      unit,
      bottleSize: Number(item.bottleSize) || 0,
      bottleUnit: item.bottleUnit || '',
    };
    const logEntry = buildInventoryLogEntry(item, {
      type: 'MOVE',
      shelf: `${sourceShelf} → ${targetShelf}`,
      fromShelf: sourceShelf,
      toShelf: targetShelf,
      amount: moveAmount,
      reason: reason || '선반 이동',
      inventoryId: item.id,
    });

    const applyLocal = (newRowId, historyId) => {
      setInventory(prev => {
        let next = prev
          .map(row => {
            if (row.id === item.id) return { ...row, amount: remainingSource };
            if (target && row.id === target.id) return { ...row, amount: newTargetAmount };
            return row;
          })
          .filter(row => !(row.id === item.id && remainingSource <= 0));
        if (!target && !next.some(row => row.id === newRowId)) next = [...next, { ...newRow, id: newRowId }];
        return next;
      });
      setHistory(prev => [{ ...logEntry, id: historyId }, ...prev]);
    };

    setIsSubmitting(true);
    try {
      if (isDemoMode) {
        applyLocal(`MOVE_${Date.now()}`, `MOVE_LOG_${Date.now()}`);
      } else {
        const inventoryCol = colRef('inventory');
        const sourceRef = docRef('inventory', item.id);
        const targetRef = target ? docRef('inventory', target.id) : doc(inventoryCol);
        const histRef = doc(colRef('history'));

        await runTransaction(db, async (tx) => {
          const sourceSnap = await tx.get(sourceRef);
          const targetSnap = target ? await tx.get(targetRef) : null;
          if (!sourceSnap.exists() || roundQty(sourceSnap.data()?.amount) !== sourceAmount) throw new Error('STALE_INVENTORY');
          if (target && (!targetSnap.exists() || roundQty(targetSnap.data()?.amount) !== roundQty(target.amount))) throw new Error('STALE_INVENTORY');

          if (remainingSource <= 0) tx.delete(sourceRef);
          else tx.update(sourceRef, { amount: remainingSource });

          if (target) tx.update(targetRef, { amount: newTargetAmount });
          else tx.set(targetRef, newRow);

          tx.set(histRef, logEntry);
        });
        applyLocal(targetRef.id, histRef.id);
      }
      invalidateLiveFetchCaches();
      setShelfMoveModal(null);
      showAlert('완료', `${item.chemicalName} ${formatQty(moveAmount)}${unit}을(를) ${sourceShelf} → ${targetShelf} 선반으로 옮겼습니다.${target ? '\n같은 물질이 있던 선반이라 수량을 합쳤습니다.' : ''}`);
    } catch (e) {
      console.error(e);
      if (e?.message === 'STALE_INVENTORY') {
        showAlert('안내', '그사이 재고가 다른 곳에서 변경되었습니다. 화면이 최신 재고로 갱신되면 다시 시도해주세요.');
      } else {
        showAlert('오류', '선반 이동 저장 실패: ' + (e?.message || ''));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  // ✅ 예전 데이터에 남아 있는 소수점 오차(예: 0.30000000000000004)를 한 번에 정리
  const inventoryRoundingTargets = useMemo(
    () => inventory.filter(item => Number.isFinite(Number(item.amount)) && roundQty(item.amount) !== Number(item.amount)),
    [inventory]
  );

  const handleCleanupInventoryRounding = () => {
    const targets = inventoryRoundingTargets;
    if (targets.length === 0) return;
    showConfirm('소수점 오차 정리', `재고 ${targets.length}건의 수량을 소수 셋째 자리로 정리합니다.\n(예: 0.30000000000000004 → 0.3) 진행하시겠습니까?`, async () => {
      if (isDemoMode) {
        setInventory(prev => prev.map(item => ({ ...item, amount: roundQty(item.amount) })));
        return;
      }
      try {
        for (let i = 0; i < targets.length; i += 400) {
          const batch = writeBatch(db);
          targets.slice(i, i + 400).forEach(item => {
            batch.update(docRef('inventory', item.id), { amount: roundQty(item.amount) });
          });
          await batch.commit();
        }
        setInventory(prev => prev.map(item => ({ ...item, amount: roundQty(item.amount) })));
        showAlert('완료', `재고 ${targets.length}건의 수량을 정리했습니다.`);
      } catch (e) {
        showAlert('오류', '정리 중 오류가 발생했습니다: ' + e.message);
      }
    });
  };


  const renderInventoryAdjustModal = () => {
    if (!inventoryAdjustModal) return null;
    const currentAmount = roundQty(inventoryAdjustModal.currentAmount ?? inventoryAdjustModal.amount ?? 0);
    const actualAmount = roundQty(inventoryAdjustModal.actualAmount || 0);
    const delta = roundQty(actualAmount - currentAmount);
    const hasBottlePreset = Number(inventoryAdjustModal.bottleSize) > 0;

    return (
      <div className="fixed inset-0 bg-black/55 flex items-end sm:items-center justify-center z-[120] p-2 sm:p-4">
        <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg max-h-[calc(100dvh-0.5rem)] sm:max-h-[85vh] overflow-hidden flex flex-col">
          <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
            <div>
              <h3 className="text-lg font-bold text-slate-800">재고 불일치 빠른 보정</h3>
              <p className="text-sm text-slate-500 mt-1">실사 수량 기준으로 즉시 맞추고, 보정 이력을 남깁니다.</p>
            </div>
            <button onClick={() => setInventoryAdjustModal(null)} className="text-slate-400 hover:text-slate-600"><X size={20}/></button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border bg-slate-50 p-4">
              <div className="text-xs font-bold text-slate-500">대상 물질</div>
              <div className="mt-1 font-bold text-slate-800">{inventoryAdjustModal.chemicalName}</div>
              <div className="mt-1 text-xs text-slate-500">{inventoryAdjustModal.storage} · {inventoryAdjustModal.labName} · {inventoryAdjustModal.shelf || '미지정'}</div>
            </div>
            <div className="rounded-xl border bg-blue-50 p-4">
              <div className="text-xs font-bold text-blue-700">현재 전산 재고</div>
              <div className="mt-1 text-2xl font-bold text-blue-700">{formatQty(currentAmount)}{inventoryAdjustModal.unit || 'L'}</div>
              <div className="mt-1 text-xs text-blue-600">{inventoryAdjustModal.manufacturer || '-'} · {inventoryAdjustModal.chemType || '미지정'}</div>
            </div>
          </div>

          <div className="space-y-3 overflow-y-auto px-5 pb-6 sm:px-6">
            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">실재고 수량</label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={inventoryAdjustModal.actualAmount}
                  onChange={e => setInventoryAdjustModal(prev => ({ ...prev, actualAmount: e.target.value }))}
                  className="flex-1 border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  placeholder="실재고를 입력하세요"
                />
                <span className="px-4 flex items-center rounded-xl bg-slate-100 text-slate-600 font-bold">{inventoryAdjustModal.unit || 'L'}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setInventoryAdjustModal(prev => ({ ...prev, actualAmount: String(currentAmount) }))} className="px-3 py-2 rounded-lg border bg-white text-slate-600 text-sm font-bold hover:bg-slate-50">현재값 복원</button>
              <button type="button" onClick={() => setInventoryAdjustModal(prev => ({ ...prev, actualAmount: '0' }))} className="px-3 py-2 rounded-lg border border-rose-200 bg-rose-50 text-rose-600 text-sm font-bold hover:bg-rose-100">0으로 정리</button>
              {hasBottlePreset && (
                <>
                  <button type="button" onClick={() => setInventoryAdjustModal(prev => ({ ...prev, actualAmount: String(Math.max(0, roundQty(Number(prev.actualAmount || 0) - Number(prev.bottleSize || 0)))) }))} className="px-3 py-2 rounded-lg border bg-white text-slate-600 text-sm font-bold hover:bg-slate-50">-1 {inventoryAdjustModal.bottleUnit || '병'}</button>
                  <button type="button" onClick={() => setInventoryAdjustModal(prev => ({ ...prev, actualAmount: String(roundQty(Number(prev.actualAmount || 0) + Number(prev.bottleSize || 0))) }))} className="px-3 py-2 rounded-lg border bg-white text-slate-600 text-sm font-bold hover:bg-slate-50">+1 {inventoryAdjustModal.bottleUnit || '병'}</button>
                </>
              )}
            </div>

            <div className={`rounded-xl border px-4 py-3 text-sm ${delta === 0 ? 'bg-slate-50 text-slate-600 border-slate-200' : delta > 0 ? 'bg-green-50 text-green-700 border-green-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
              변경 차이: <span className="font-bold">{delta > 0 ? '+' : ''}{formatQty(delta)}{inventoryAdjustModal.unit || 'L'}</span>
              {hasBottlePreset && actualAmount > 0 && (
                <span className="ml-2 text-xs opacity-80">= {formatBottleText(actualAmount, inventoryAdjustModal.unit, inventoryAdjustModal.bottleSize, inventoryAdjustModal.bottleUnit || '병')}</span>
              )}
            </div>

            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">보정 사유</label>
              <textarea
                rows={3}
                value={inventoryAdjustModal.reason}
                onChange={e => setInventoryAdjustModal(prev => ({ ...prev, reason: e.target.value }))}
                className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                placeholder="예: 실사 결과 1병 누락 발견, 라벨 오기입 수정"
              />
            </div>
          </div>

          <div className="sticky bottom-0 mt-auto flex gap-3 border-t bg-white px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:px-6">
            <button onClick={() => setInventoryAdjustModal(null)} className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200">취소</button>
            <button onClick={handleQuickInventoryAdjust} className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 shadow">재고 보정 저장</button>
          </div>
        </div>
      </div>
    );
  };

  const renderInventoryRecordEditModal = () => {
    if (!inventoryEditModal) return null;

    const storageOptions = Array.from(new Set([
      ...inventory.map(item => item.storage),
      ...labs.map(lab => lab.storage),
      '제1공학관', '제1과학기술관', '동물실험동', '기타',
    ].filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko'));
    const manufacturerOptions = Array.from(new Set(manufacturers.map(getManufacturerName).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ko'));
    const shelfSuggestions = getSuggestedShelves(inventoryEditModal.storage, inventoryEditModal.labName, inventoryEditModal.shelf);
    const duplicateDetected = hasDuplicateInventoryRecord(inventory, {
      ...inventoryEditModal,
      shelf: String(inventoryEditModal.shelf || '').trim() || '미지정',
      manufacturer: getManufacturerName(inventoryEditModal.manufacturer),
      chemType: normalizeChemicalType(inventoryEditModal.chemType || inventoryEditModal.type || ''),
    }, inventoryEditModal.id);

    return (
      <div className="fixed inset-0 bg-black/55 flex items-end sm:items-center justify-center z-[120] p-2 sm:p-4">
        <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-3xl max-h-[calc(100dvh-0.5rem)] sm:max-h-[88vh] overflow-hidden flex flex-col">
          <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
            <div>
              <h3 className="text-lg font-bold text-slate-800">재고 기본 정보 수정</h3>
              <p className="text-sm text-slate-500 mt-1">실험실, 저장소, 선반, 제조사, 물질명 등 잘못 들어간 재고 데이터를 바로잡습니다.</p>
            </div>
            <button onClick={() => setInventoryEditModal(null)} className="text-slate-400 hover:text-slate-600"><X size={20}/></button>
          </div>

          <div className="overflow-y-auto px-5 pb-6 sm:px-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">저장소</label>
                <select
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.storage}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, storage: e.target.value }))}>
                  <option value="">저장소 선택</option>
                  {storageOptions.map(storage => <option key={storage} value={storage}>{storage}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">실험실</label>
                <input
                  list="inventory-edit-lab-list"
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.labName}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, labName: e.target.value }))}
                  placeholder="실험실명 입력 또는 선택"
                />
                <datalist id="inventory-edit-lab-list">
                  {[...labs].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko')).map((lab) => <option key={lab.id || lab.name} value={lab.name} />)}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">선반</label>
                <input
                  list="inventory-edit-shelf-list"
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.shelf}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, shelf: e.target.value }))}
                  placeholder="미입력 시 미지정"
                />
                <datalist id="inventory-edit-shelf-list">
                  {shelfSuggestions.map((shelf) => <option key={shelf} value={shelf} />)}
                </datalist>
                {shelfSuggestions.length > 0 && <p className="mt-1 text-[11px] text-slate-400">추천 선반: {shelfSuggestions.slice(0, 6).join(', ')}</p>}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">제조사</label>
                <input
                  list="inventory-edit-manufacturer-list"
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.manufacturer}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, manufacturer: e.target.value }))}
                  placeholder="제조사 입력 또는 선택"
                />
                <datalist id="inventory-edit-manufacturer-list">
                  {manufacturerOptions.map((name) => <option key={name} value={name} />)}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">물질명</label>
                <input
                  list="inventory-edit-chemical-list"
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.chemicalName}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, chemicalName: e.target.value }))}
                  placeholder="한글/영문 물질명"
                />
                <datalist id="inventory-edit-chemical-list">
                  {[...chemicals].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko')).map((chemical) => <option key={chemical.id || chemical.name} value={chemical.name} />)}
                </datalist>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">성상</label>
                <select
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.chemType}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, chemType: e.target.value }))}>
                  {CHEM_TYPE_OPTIONS.map(type => <option key={type} value={type}>{type}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">수량</label>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                  value={inventoryEditModal.amount}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, amount: e.target.value }))}
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">단위</label>
                <select
                  className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                  value={QTY_UNITS.includes(inventoryEditModal.unit) ? inventoryEditModal.unit : 'L'}
                  onChange={e => setInventoryEditModal(prev => ({ ...prev, unit: e.target.value }))}>
                  {QTY_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>

            <div className="mt-5">
              <label className="block text-xs font-bold text-slate-600 mb-1.5">수정 사유</label>
              <textarea
                rows={3}
                className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                value={inventoryEditModal.reason}
                onChange={e => setInventoryEditModal(prev => ({ ...prev, reason: e.target.value }))}
                placeholder="예: 잘못 등록된 실험실/제조사 정정, 저장소 위치 오기입 수정"
              />
            </div>

            {duplicateDetected && (
              <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
                동일한 저장소/실험실/선반/물질/제조사 조합이 이미 존재합니다. 중복 행 생성을 막기 위해 현재 상태로는 저장되지 않습니다.
              </div>
            )}

            {inventoryEditModal.lastEditedAt && (
              <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                최근 수정: <span className="font-bold text-slate-700">{formatAdminDateTime(inventoryEditModal.lastEditedAt)}</span> · {inventoryEditModal.lastEditReason || '-'}
              </div>
            )}
          </div>

          <div className="sticky bottom-0 mt-auto flex gap-3 border-t bg-white px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:px-6">
            <button onClick={() => setInventoryEditModal(null)} className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200">취소</button>
            <button onClick={handleSaveInventoryRecordEdit} className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 shadow">재고 정보 저장</button>
          </div>
        </div>
      </div>
    );
  };

  // ──────────────────────────────────────────────────────────
  // 반출입 대장 인쇄: 수기 대장 양식(일자·구분·선반·실험실·물질명·수량·제조사·성명)
  //  - 선택한 날짜·저장소의 신청을 채워 인쇄 / 선반·성명 칸은 비워 둠 (현장에서 직접 기록)
  // ──────────────────────────────────────────────────────────
  const openLedgerModal = () => {
    setLedgerModal({ date: getTodayString(), storage: STORAGE_NAMES[1] || STORAGE_NAMES[0], includePending: true, rows: null, loading: false });
  };

  const loadLedgerRows = async (opts) => {
    const { date, storage, includePending } = opts;
    setLedgerModal(prev => ({ ...prev, ...opts, loading: true }));
    try {
      let list;
      if (isDemoMode) {
        list = requests.filter(r => (r.actionDate || r.date) === date);
      } else {
        // 날짜 하나로만 조회 → 색인 필요 없음, 그날 신청만 읽음
        const snapshot = await getDocs(query(colRef('requests'), where('actionDate', '==', date)));
        list = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      }
      const rows = list
        .filter(r => (storage === '전체' || r.storage === storage) && r.status !== 'REJECTED' && (includePending || r.status === 'APPROVED'))
        .sort((a, b) => String(a.storage).localeCompare(String(b.storage), 'ko') || String(a.labName).localeCompare(String(b.labName), 'ko') || (a.createdAt || 0) - (b.createdAt || 0));
      setLedgerModal(prev => ({ ...prev, rows, loading: false }));
    } catch (e) {
      setLedgerModal(prev => ({ ...prev, loading: false }));
      showAlert('오류', '신청 목록을 불러오지 못했습니다: ' + (e?.message || ''));
    }
  };

  const ledgerQtyText = (r) => {
    const unit = r.unit || 'L';
    const bottle = formatBottleText(r.amount, unit, r.bottleSize, r.bottleUnit);
    return bottle ? `${formatQty(r.amount)}${unit}(${bottle})` : `${formatQty(r.amount)}${unit}`;
  };

  const buildLedgerHtml = (rows, date, storage) => {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const [, m, d] = date.split('-');
    const dayText = `${Number(m)}.${Number(d)}`;
    const MIN_ROWS = 36; // 빈 줄을 채워 A4 한 장 분량으로 인쇄
    const filled = rows.map(r => `<tr><td>${esc(dayText)}</td><td>${r.type === 'OUT' ? '반출' : '반입'}</td><td></td><td class="l">${esc(r.labName)}</td><td class="l">${esc(r.chemicalName)}</td><td>${esc(ledgerQtyText(r))}</td><td>${esc(getManufacturerName(r.manufacturer) || '')}</td><td></td></tr>`);
    const blanks = Array.from({ length: Math.max(0, MIN_ROWS - rows.length) }, () => '<tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>');
    const storageLabel = storage === '전체' ? '전체 저장소' : `${storage} ${STORAGE_HOURS[storage]?.room || ''}`;
    return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>위험물 저장소 반출입 대장</title><style>
      @page{size:A4 portrait;margin:12mm 10mm}
      body{font-family:'Malgun Gothic','맑은 고딕','Noto Sans KR',sans-serif;margin:0;color:#000}
      .title{display:flex;justify-content:space-between;align-items:flex-end;margin:0 0 6px;font-size:11pt}
      .title b{font-size:14pt}
      table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:9.5pt}
      th{background:#5b9bd5;color:#fff;font-weight:700;border:1px solid #000;padding:5px 2px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      td{border:1px solid #000;height:24px;padding:0 4px;text-align:center;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      td.l{text-align:left}
    </style></head><body>
      <div class="title"><b>위험물 저장소 반출입 대장</b><span>${esc(storageLabel)} · ${esc(date.replace(/-/g, '.'))}(${esc(WEEKDAY_KO[new Date(date + 'T00:00:00').getDay()])})</span></div>
      <table><colgroup><col style="width:6%"><col style="width:6.5%"><col style="width:8.5%"><col style="width:21%"><col style="width:23%"><col style="width:10%"><col style="width:14%"><col style="width:11%"></colgroup>
      <thead><tr><th>일자</th><th>구분</th><th>선반</th><th>실험실</th><th>물질명</th><th>수량</th><th>제조사</th><th>성명</th></tr></thead>
      <tbody>${filled.join('')}${blanks.join('')}</tbody></table>
    </body></html>`;
  };

  const handlePrintLedger = () => {
    if (!ledgerModal?.rows) return;
    const html = buildLedgerHtml(ledgerModal.rows, ledgerModal.date, ledgerModal.storage);
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const frameDoc = frame.contentWindow?.document;
    if (!frameDoc) { document.body.removeChild(frame); showAlert('안내', '이 화면에서는 인쇄할 수 없습니다.'); return; }
    frameDoc.open(); frameDoc.write(html); frameDoc.close();
    setTimeout(() => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch { showAlert('안내', '이 화면에서는 인쇄가 막혀 있습니다. 실제 사이트에서 다시 시도해주세요.'); }
      setTimeout(() => { try { document.body.removeChild(frame); } catch { /* 무시 */ } }, 1500);
    }, 300);
  };

  const renderLedgerModal = () => {
    if (!ledgerModal) return null;
    const { date, storage, includePending, rows, loading } = ledgerModal;
    const change = (patch) => loadLedgerRows({ date, storage, includePending, ...patch });
    return (
      <div className="fixed inset-0 bg-black/55 flex items-end sm:items-center justify-center z-[120] p-2 sm:p-4">
        <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-3xl max-h-[calc(100dvh-0.5rem)] sm:max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-start justify-between gap-3 px-5 pt-5">
            <div>
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2"><Printer size={20} className="text-blue-600" /> 반출입 대장 인쇄</h3>
              <p className="text-sm text-slate-500 mt-1">선택한 날짜의 신청을 대장 양식으로 인쇄합니다. 선반·성명 칸은 비워서 인쇄됩니다.</p>
            </div>
            <button onClick={() => setLedgerModal(null)} className="text-slate-400 hover:text-slate-600"><X size={20} /></button>
          </div>
          <div className="px-5 pt-3 flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">반출입 예정일
              <input type="date" value={date} onChange={e => change({ date: e.target.value })} className="border rounded-lg px-2 py-2 text-sm text-slate-800" />
            </label>
            <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">저장소
              <select value={storage} onChange={e => change({ storage: e.target.value })} className="border rounded-lg px-2 py-2 text-sm text-slate-800 bg-white">
                {STORAGE_NAMES.map(st => <option key={st} value={st}>{st}</option>)}
                <option value="전체">전체 저장소</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-600 pb-2.5">
              <input type="checkbox" checked={includePending} onChange={e => change({ includePending: e.target.checked })} /> 승인 대기 포함
            </label>
          </div>
          <div className="flex-1 overflow-auto px-5 py-3">
            {loading ? (
              <div className="p-6 text-center text-slate-500 text-sm">불러오는 중...</div>
            ) : !rows ? null : rows.length === 0 ? (
              <div className="p-6 text-center text-slate-500 text-sm rounded-xl border bg-slate-50">이 날짜에 해당하는 신청이 없습니다. 빈 대장으로 인쇄할 수 있습니다.</div>
            ) : (
              <table className="w-full text-xs border border-slate-400">
                <thead><tr className="bg-[#5b9bd5] text-white">{['일자', '구분', '선반', '실험실', '물질명', '수량', '제조사', '성명'].map(h => <th key={h} className="border border-slate-500 px-1.5 py-1.5 whitespace-nowrap">{h}</th>)}</tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id} className="text-center">
                      <td className="border border-slate-400 px-1.5 py-1.5">{date.slice(5).replace('-', '.').replace(/^0/, '')}</td>
                      <td className="border border-slate-400 px-1.5">{r.type === 'OUT' ? '반출' : '반입'}</td>
                      <td className="border border-slate-400 px-1.5 bg-slate-50"></td>
                      <td className="border border-slate-400 px-1.5 text-left">{r.labName}</td>
                      <td className="border border-slate-400 px-1.5 text-left">{r.chemicalName}{r.status === 'PENDING' && <span className="ml-1 text-[10px] text-amber-600">(대기)</span>}</td>
                      <td className="border border-slate-400 px-1.5 whitespace-nowrap">{ledgerQtyText(r)}</td>
                      <td className="border border-slate-400 px-1.5">{getManufacturerName(r.manufacturer)}</td>
                      <td className="border border-slate-400 px-1.5 bg-slate-50"></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="border-t px-5 py-3 flex items-center gap-3">
            <span className="text-xs text-slate-500 flex-1">{rows ? `${rows.length}건 · 빈 줄을 채워 A4 한 장으로 인쇄` : ''}</span>
            <button onClick={() => setLedgerModal(null)} className="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-600 font-bold text-sm">닫기</button>
            <button onClick={handlePrintLedger} disabled={!rows || loading} className="px-5 py-2.5 rounded-xl bg-blue-600 text-white font-bold text-sm disabled:opacity-50 flex items-center gap-1.5"><Printer size={16} /> 인쇄</button>
          </div>
        </div>
      </div>
    );
  };

  const renderShelfMoveModal = () => {
    if (!shelfMoveModal) return null;
    const { item } = shelfMoveModal;
    const unit = item.unit || 'L';
    const sourceShelf = item.shelf || '미지정';
    const sourceAmount = roundQty(item.amount);
    const moveAmount = roundQty(shelfMoveModal.moveAmount);
    const targetShelf = String(shelfMoveModal.targetShelf || '').trim();
    const remaining = roundQty(sourceAmount - moveAmount);
    const target = targetShelf ? findShelfMoveTarget(item, targetShelf) : null;
    const suggestions = getSuggestedShelves(item.storage, item.labName).filter(shelf => shelf !== sourceShelf);
    const bottleSize = Number(item.bottleSize) || 0;
    const invalidAmount = !(moveAmount > 0) || moveAmount > sourceAmount;
    const setMove = (patch) => setShelfMoveModal(prev => ({ ...prev, ...patch }));

    return (
      <div className="fixed inset-0 bg-black/55 flex items-end sm:items-center justify-center z-[120] p-2 sm:p-4">
        <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg max-h-[calc(100dvh-0.5rem)] sm:max-h-[88vh] overflow-hidden flex flex-col">
          <div className="flex items-start justify-between gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
            <div>
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2"><MoveRight size={20} className="text-emerald-600"/> 선반 이동</h3>
              <p className="text-sm text-slate-500 mt-1">전체 또는 일부만 다른 선반으로 옮깁니다. 이동 내역은 기록에 남습니다.</p>
            </div>
            <button onClick={() => setShelfMoveModal(null)} className="text-slate-400 hover:text-slate-600"><X size={20}/></button>
          </div>

          <div className="overflow-y-auto px-5 pb-5 sm:px-6 space-y-4 mt-4">
            <div className="rounded-xl border bg-slate-50 p-4">
              <div className="font-bold text-slate-800">{item.chemicalName}</div>
              <div className="mt-1 text-xs text-slate-500">{item.storage} · {item.labName} · {getManufacturerName(item.manufacturer) || '제조사 미지정'}</div>
              <div className="mt-2 text-sm">현재 <b className="text-blue-700">{sourceShelf}</b> 선반에 <b className="text-blue-700">{formatQty(sourceAmount)}{unit}</b>
                {bottleSize > 0 && item.bottleUnit && <span className="text-slate-500"> ({formatBottleText(sourceAmount, unit, bottleSize, item.bottleUnit)})</span>}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">옮길 선반</label>
              <input list="shelf-move-list" value={shelfMoveModal.targetShelf}
                onChange={e => setMove({ targetShelf: e.target.value })}
                className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                placeholder="예: B-2" autoFocus />
              <datalist id="shelf-move-list">{suggestions.map(shelf => <option key={shelf} value={shelf} />)}</datalist>
              {suggestions.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {suggestions.slice(0, 10).map(shelf => (
                    <button key={shelf} type="button" onClick={() => setMove({ targetShelf: shelf })}
                      className={`px-2.5 py-1 rounded-full border text-xs font-bold transition ${targetShelf === shelf ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-emerald-300'}`}>
                      {shelf}
                    </button>
                  ))}
                </div>
              )}
              {target && (
                <div className="mt-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800">
                  {targetShelf} 선반에 같은 물질이 이미 {formatQty(target.amount)}{target.unit || 'L'} 있습니다. 옮기면 한 줄로 합쳐집니다.
                </div>
              )}
            </div>

            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">옮길 수량</label>
              <div className="flex gap-2">
                <input type="number" min="0" step="0.1" inputMode="decimal" value={shelfMoveModal.moveAmount}
                  onChange={e => setMove({ moveAmount: e.target.value })}
                  className="flex-1 border p-3 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 focus:outline-none" />
                <span className="px-4 flex items-center rounded-xl bg-slate-100 text-slate-600 font-bold">{unit}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <button type="button" onClick={() => setMove({ moveAmount: String(sourceAmount) })} className="px-3 py-1.5 rounded-lg border bg-white text-slate-600 text-xs font-bold hover:bg-slate-50">전체</button>
                {bottleSize > 0 && item.bottleUnit && [1, 2, 3].filter(n => n * bottleSize <= sourceAmount + 1e-9).map(n => (
                  <button key={n} type="button" onClick={() => setMove({ moveAmount: String(roundQty(n * bottleSize)) })} className="px-3 py-1.5 rounded-lg border bg-white text-slate-600 text-xs font-bold hover:bg-slate-50">{n}{item.bottleUnit}</button>
                ))}
              </div>
              <div className={`mt-2 text-xs ${invalidAmount ? 'text-rose-600 font-bold' : 'text-slate-500'}`}>
                {invalidAmount
                  ? (moveAmount > sourceAmount ? '현재 재고보다 많이 옮길 수 없습니다.' : '옮길 수량을 입력해주세요.')
                  : `이동 후: ${sourceShelf} ${formatQty(remaining)}${unit}${remaining <= 0 ? ' (행 삭제)' : ''} → ${targetShelf || '?'} ${formatQty(target ? roundQty(Number(target.amount) + moveAmount) : moveAmount)}${unit}`}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">사유 <span className="font-normal text-slate-400">(선택)</span></label>
              <input value={shelfMoveModal.reason} onChange={e => setMove({ reason: e.target.value })}
                className="w-full border p-3 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                placeholder="예: 선반 재배치, 점검 시 위치 정정" />
            </div>
          </div>

          <div className="sticky bottom-0 mt-auto flex gap-3 border-t bg-white px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:px-6">
            <button onClick={() => setShelfMoveModal(null)} className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200">취소</button>
            <button onClick={handleShelfMove} disabled={isSubmitting || invalidAmount || !targetShelf} className="flex-1 py-3 rounded-xl bg-emerald-600 text-white font-bold hover:bg-emerald-700 shadow disabled:opacity-50 disabled:cursor-not-allowed">이동하기</button>
          </div>
        </div>
      </div>
    );
  };

  const renderInvEditModal = () => {
    if (!invEditModal) return null;
    return (
      <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-2 sm:p-4">
        <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-sm max-h-[calc(100dvh-0.5rem)] sm:max-h-[80vh] overflow-hidden flex flex-col">
          <div className="flex items-center justify-between px-5 pt-5 sm:px-6 sm:pt-6">
            <h3 className="text-lg font-bold text-slate-800">병/캔 단위 설정</h3>
            <button onClick={() => setInvEditModal(null)} className="text-slate-400 hover:text-slate-600"><X size={20}/></button>
          </div>
          <div className="overflow-y-auto px-5 pb-6 sm:px-6">
            <div className="bg-slate-50 rounded-lg p-3 text-sm text-slate-600">
            <div className="font-bold text-slate-800">{invEditModal.chemicalName}</div>
            <div className="text-xs text-slate-500">{invEditModal.storage} · {invEditModal.labName}</div>
            <div className="text-xs text-slate-500 mt-1">현재 재고: <span className="font-bold text-blue-600">{formatQty(invEditModal.amount)}{invEditModal.unit || 'L'}</span></div>
          </div>
          <div className="space-y-3">
            <div>
              <label className="text-xs font-bold text-slate-600 block mb-1.5">용기 타입 선택</label>
              <div className="flex gap-2 flex-wrap">
                {[
                  { label: '🍶 4L 병', size: 4, unit: '병', custom: false },
                  { label: '🥫 18L 캔', size: 18, unit: '캔', custom: false },
                  { label: '✏️ 직접', size: -1, unit: '', custom: true },
                  { label: '없음', size: 0, unit: '', custom: false },
                ].map(opt => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => {
                      if (opt.custom) {
                        setInvEditModal({...invEditModal, isCustom: true,
                          bottleSize: Number(invEditModal.customSize)||0,
                          bottleUnit: invEditModal.customUnit||'병'});
                      } else {
                        setInvEditModal({...invEditModal, isCustom: false,
                          bottleSize: opt.size, bottleUnit: opt.unit});
                      }
                    }}
                    className={`flex-1 min-w-[60px] py-2 px-2 rounded-lg text-xs font-bold border-2 transition ${
                      opt.custom
                        ? (invEditModal.isCustom ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-500')
                        : (!invEditModal.isCustom && invEditModal.bottleSize === opt.size && invEditModal.bottleUnit === opt.unit ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-500')
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {/* 직접입력 시 용량/단위 입력 */}
              {invEditModal.isCustom && (
                <div className="flex gap-2 mt-2">
                  <div className="flex-1">
                    <label className="text-xs text-slate-500 block mb-1">1개당 용량</label>
                    <input type="number" min="0.1" step="0.1"
                      className="w-full border p-2 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
                      placeholder="예: 2.5"
                      value={invEditModal.customSize || ''}
                      onChange={e => setInvEditModal({...invEditModal,
                        customSize: e.target.value,
                        bottleSize: Number(e.target.value) || 0})}
                    />
                  </div>
                  <div className="flex-1">
                    <label className="text-xs text-slate-500 block mb-1">단위</label>
                    <select className="w-full border p-2 rounded-lg text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                      value={invEditModal.customUnit || '병'}
                      onChange={e => setInvEditModal({...invEditModal,
                        customUnit: e.target.value, bottleUnit: e.target.value})}
                    >
                      {['병','캔','개','팩','박스'].map(u => <option key={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
            {invEditModal.bottleSize > 0 && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-sm text-blue-700 font-medium">
                현재 재고 {formatQty(invEditModal.amount)}{invEditModal.unit || 'L'} = <span className="text-lg font-bold">{formatBottleText(invEditModal.amount, invEditModal.unit, invEditModal.bottleSize, invEditModal.bottleUnit || '병')}</span>
                <div className="mt-1 text-xs text-blue-500">1{invEditModal.bottleUnit || '병'} = {formatQty(invEditModal.bottleSize)}{invEditModal.unit || 'L'} 기준으로 자동 계산됩니다.</div>
              </div>
            )}
          </div>
          </div>
          <div className="sticky bottom-0 mt-auto flex gap-3 border-t bg-white px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] sm:px-6">
            <button onClick={() => setInvEditModal(null)} className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-600 font-bold hover:bg-slate-200">취소</button>
            <button onClick={handleSaveInvBottleUnit} className="flex-1 py-3 rounded-xl bg-blue-600 text-white font-bold hover:bg-blue-700 shadow">저장</button>
          </div>
        </div>
      </div>
    );
  };

  // --- View Components ---
  const renderModal = () => {
      if (!modal.isOpen) return null;
      return (
          <div className="fixed inset-0 bg-black/45 z-[260] flex items-start justify-center p-4 pt-6 md:pt-10">
              <div className="bg-white rounded-xl shadow-2xl max-w-sm w-full p-6 animate-in zoom-in-95 border border-slate-200">
                  <h3 className={`text-xl font-bold mb-2 flex items-center gap-2 ${modal.type === 'confirm' ? 'text-orange-600' : 'text-blue-600'}`}>
                      {modal.type === 'confirm' ? <AlertTriangle size={24}/> : <Info size={24}/>} {modal.title}
                  </h3>
                  <p className="text-slate-600 mb-6 leading-relaxed whitespace-pre-line">{modal.message}</p>
                  <div className="flex gap-3 justify-end">
                      {modal.type === 'confirm' && <button onClick={closeModal} className="px-4 py-2 bg-slate-200 rounded-lg hover:bg-slate-300 font-medium">취소</button>}
                      <button onClick={() => { if(modal.onConfirm) modal.onConfirm(); closeModal(); }} className={`px-4 py-2 text-white rounded-lg font-medium ${modal.type === 'confirm' ? 'bg-orange-600 hover:bg-orange-700' : 'bg-blue-600 hover:bg-blue-700'}`}>확인</button>
                  </div>
              </div>
          </div>
      );
  };

  const renderSubmittingOverlay = () => {
      if (!isSubmitting) return null;
      return (
          <div className="fixed inset-0 bg-black/45 z-[190] flex items-center justify-center p-4">
              <div className="bg-white rounded-2xl shadow-2xl px-8 py-7 text-center max-w-sm w-full">
                  <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mx-auto mb-4"></div>
                  <h3 className="text-lg font-bold text-slate-800">잠시만 기다려주세요</h3>
                  <p className="text-sm text-slate-500 mt-2">저장하고 있습니다. 중복 저장을 막기 위해 버튼은 잠시 비활성화됩니다.</p>
              </div>
          </div>
      );
  };

  // ── 공지사항 관리 화면 (관리자 전용) ──
  const renderNoticesScreen = () => (
    <div className="space-y-6 max-w-3xl mx-auto">
      <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2">
        <Megaphone className="text-yellow-500"/> 공지사항 관리
      </h2>

      {/* 작성 폼 */}
      <div className="bg-white rounded-xl shadow border p-5 space-y-3">
        <h3 className="font-bold text-slate-700 text-sm uppercase tracking-wide">새 공지사항 작성</h3>
        <input
          type="text"
          placeholder="제목"
          className="w-full border p-2.5 rounded-lg focus:ring-2 focus:ring-yellow-400 text-sm"
          value={noticeForm.title}
          onChange={e => setNoticeForm({...noticeForm, title: e.target.value})}
        />
        <textarea
          placeholder="내용을 입력하세요..."
          rows={4}
          className="w-full border p-2.5 rounded-lg focus:ring-2 focus:ring-yellow-400 text-sm resize-none"
          value={noticeForm.content}
          onChange={e => setNoticeForm({...noticeForm, content: e.target.value})}
        />
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-2 text-sm text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              className="w-4 h-4 accent-red-500"
              checked={noticeForm.important}
              onChange={e => setNoticeForm({...noticeForm, important: e.target.checked})}
            />
            <span className="text-red-600 font-bold">🔴 중요 공지</span>
          </label>
          <button
            onClick={handleSaveNotice}
            className="px-5 py-2 bg-yellow-500 hover:bg-yellow-600 text-white rounded-lg font-bold text-sm transition"
          >
            등록하기
          </button>
        </div>
      </div>

      {/* 공지 목록 */}
      <div className="space-y-3">
        {notices.length === 0 ? (
          <div className="text-center py-12 text-slate-400 bg-white rounded-xl border shadow-sm">
            <Megaphone size={40} className="mx-auto mb-2 opacity-30"/>
            <p>등록된 공지사항이 없습니다.</p>
          </div>
        ) : notices.map(n => (
          <div key={n.id} className={`bg-white rounded-xl border shadow-sm p-4 flex gap-3 ${n.important ? 'border-red-300 bg-red-50/30' : ''}`}>
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                {n.important && <span className="text-xs font-bold bg-red-500 text-white px-2 py-0.5 rounded-full">중요</span>}
                <span className="font-bold text-slate-800">{n.title}</span>
              </div>
              <p className="text-sm text-slate-600 whitespace-pre-wrap">{n.content}</p>
              <span className="text-xs text-slate-400 mt-1 block">{n.date}</span>
            </div>
            <button
              onClick={() => handleDeleteNotice(n.id)}
              className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition self-start"
            >
              <Trash2 size={15}/>
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  const renderLoginScreen = () => (
    <div className="flex-1 min-h-screen overflow-y-auto bg-gradient-to-b from-slate-50 to-slate-200/60 flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md py-8">
        <div className="text-center mb-6">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-orange-100 flex items-center justify-center mb-3 shadow-sm">
            <ShieldAlert className="w-8 h-8 text-orange-600" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">위험물 저장소 관리</h1>
          <p className="text-sm text-slate-500 mt-1">반출입 신청 · 재고 관리</p>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 space-y-3">
          {!firebaseInitialized ? (
            <div className="flex items-center justify-center gap-2 text-blue-600 py-6">
              <Cloud className="animate-bounce" size={20}/>
              <span className="text-sm font-bold">서버 연결 중...</span>
            </div>
          ) : (
            <>
              {isDemoMode && (
                <div className="bg-orange-50 border border-orange-200 text-orange-800 text-xs p-3 rounded-xl font-medium flex items-start gap-2">
                  <WifiOff size={16} className="flex-shrink-0 mt-0.5" />
                  <span>서버에 연결하지 못해 <b>데모 모드</b>로 실행 중입니다. 지금 입력하는 내용은 저장되지 않습니다.</span>
                </div>
              )}
              <button onClick={handleUserEntry} className="w-full text-left p-4 rounded-xl border-2 border-blue-100 bg-blue-50/60 hover:border-blue-300 hover:bg-blue-50 transition flex items-center gap-4 group">
                <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center flex-shrink-0"><Users size={22} /></div>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-slate-800">실험실 사용자</div>
                  <div className="text-xs text-slate-500 mt-0.5">반출입 신청 · 신청 현황 · 보관 현황</div>
                </div>
                <ChevronRight size={18} className="text-slate-400 group-hover:text-blue-600" />
              </button>
              <button onClick={handleAdminButton} className="w-full text-left p-4 rounded-xl border-2 border-slate-100 bg-slate-50 hover:border-slate-300 transition flex items-center gap-4 group">
                <div className="w-11 h-11 rounded-xl bg-slate-800 text-white flex items-center justify-center flex-shrink-0"><Settings size={22} /></div>
                <div className="flex-1 min-w-0">
                  <div className="font-bold text-slate-800">관리자</div>
                  <div className="text-xs text-slate-500 mt-0.5">승인 · 재고 관리 · 기록 조회</div>
                </div>
                <ChevronRight size={18} className="text-slate-400 group-hover:text-slate-700" />
              </button>
            </>
          )}
        </div>

        {notices.length > 0 && (
          <div className="mt-5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-500 mb-2 px-1"><Bell size={14} /> 공지사항</div>
            <div className="space-y-2">
              {notices.slice(0, 3).map(n => (
                <div key={n.id} className={`rounded-xl p-3.5 border text-sm shadow-sm ${n.important ? 'bg-red-50 border-red-200' : 'bg-white border-slate-200'}`}>
                  <div className="flex items-center gap-2">
                    {n.important && <span className="text-[10px] font-bold bg-red-500 text-white px-1.5 py-0.5 rounded-full flex-shrink-0">중요</span>}
                    <span className="font-bold text-slate-800">{n.title}</span>
                  </div>
                  <p className="text-slate-600 mt-1 text-xs leading-5 whitespace-pre-wrap">{n.content}</p>
                  <span className="text-[11px] text-slate-400 mt-1 block">{n.date}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {showPasswordModal && (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
              <form
                className="bg-white p-6 rounded-2xl shadow-xl w-full max-w-sm"
                onSubmit={(e) => { e.preventDefault(); handleAdminLogin(); }}
              >
                  <h3 className="text-lg font-bold mb-1 flex items-center gap-2"><Lock size={18} /> 관리자 로그인</h3>
                  <p className="text-xs text-slate-500 mb-4">Firebase에 등록한 관리자 이메일과 비밀번호로 로그인합니다.</p>
                  {isDemoMode ? (
                    <div className="mb-4 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2 text-xs text-orange-700">데모 모드에서는 로그인 없이 관리자 화면을 둘러볼 수 있습니다.</div>
                  ) : (
                    <div className="space-y-3 mb-4">
                      <label className="block">
                        <span className="text-xs font-bold text-slate-600">이메일</span>
                        <div className="mt-1 flex items-center gap-2 border rounded-xl px-3 focus-within:ring-2 focus-within:ring-slate-500">
                          <Mail size={16} className="text-slate-400" />
                          <input type="email" autoComplete="username" placeholder="admin@example.com" className="w-full py-3 focus:outline-none bg-transparent" autoFocus={!adminEmailInput} value={adminEmailInput} onChange={(e) => setAdminEmailInput(e.target.value)} />
                        </div>
                      </label>
                      <label className="block">
                        <span className="text-xs font-bold text-slate-600">비밀번호</span>
                        <div className="mt-1 flex items-center gap-2 border rounded-xl px-3 focus-within:ring-2 focus-within:ring-slate-500">
                          <Lock size={16} className="text-slate-400" />
                          <input type="password" autoComplete="current-password" placeholder="비밀번호" className="w-full py-3 focus:outline-none bg-transparent" autoFocus={!!adminEmailInput} value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} />
                        </div>
                      </label>
                    </div>
                  )}
                  <div className="flex gap-2">
                      <button type="button" onClick={() => { setShowPasswordModal(false); setPasswordInput(''); }} className="flex-1 bg-slate-100 text-slate-700 py-3 rounded-xl hover:bg-slate-200 font-bold">취소</button>
                      <button type="submit" disabled={isAdminLoggingIn} className="flex-1 bg-slate-800 text-white py-3 rounded-xl hover:bg-slate-900 font-bold disabled:opacity-60">{isAdminLoggingIn ? '확인 중...' : (isDemoMode ? '둘러보기' : '로그인')}</button>
                  </div>
              </form>
          </div>
      )}
    </div>
  );

  const NavItem = ({ tab, icon: Icon, label, badge, badgeTone = 'orange' }) => {
      const badgeClassMap = {
          orange: 'bg-orange-500 text-white',
          rose: 'bg-rose-500 text-white',
          emerald: 'bg-emerald-500 text-white',
          slate: 'bg-slate-700 text-slate-300',
      };
      const badgeClass = badgeClassMap[badgeTone] || badgeClassMap.orange;
      const isActive = activeTab === tab;
      return (
      <button onClick={() => navigateTo(tab)} className={`w-full text-left px-3.5 py-2.5 rounded-xl flex items-center justify-between transition ${isActive ? 'bg-white text-slate-900 shadow-sm' : 'hover:bg-slate-800 text-slate-300'}`}>
          <div className="flex items-center gap-3"><Icon size={18} className={isActive ? 'text-blue-600' : 'text-slate-400'}/> <span className="font-medium text-sm">{label}</span></div>
          {badge > 0 && <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${badgeClass}`}>{badge}</span>}
      </button>
  );
  };

  const PAGE_TITLES = {
      dashboard: '대시보드',
      notices: '공지사항 관리',
      admin_inventory: '재고 현황',
      approvals: '승인 대기 / 관리',
      history: '반출입 기록 조회',
      inspection: '월간 점검 · 보고',
      masterData: '기초 데이터 관리',
      request: '반출/반입 신청',
      my_requests: '신청 현황',
      public_status: '위험물 보관 현황',
  };

  const syncStatus = !firebaseInitialized
      ? { dot: 'bg-red-500', label: '연결 중' }
      : isDemoMode
        ? { dot: 'bg-orange-500', label: '데모 모드 (저장 안 됨)' }
        : networkState === 'offline'
          ? { dot: 'bg-red-500', label: '오프라인' }
          : isRealtimePaused
            ? { dot: 'bg-amber-400', label: '동기화 일시정지' }
            : { dot: 'bg-emerald-500', label: `동기화 ${formatSyncTime(lastSyncAt)}` };

  const renderSidebar = () => (
    <>
      {isMobileMenuOpen && <div className="fixed inset-0 bg-black/50 z-30 md:hidden" onClick={() => setIsMobileMenuOpen(false)} />}

      <div className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-900 text-white h-screen flex flex-col transform transition-transform duration-300 ease-in-out md:translate-x-0 md:static ${isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="px-5 py-5 border-b border-slate-800 flex justify-between items-start">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-orange-500/20 flex items-center justify-center"><ShieldAlert size={18} className="text-orange-400"/></div>
              <div className="font-bold">위험물 관리</div>
            </div>
            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-300">
              {currentUser === 'admin' ? <Settings size={12}/> : <Users size={12}/>}
              {currentUser === 'admin' ? '관리자' : '실험실 사용자'}
            </div>
            {currentUser === 'admin' && auth?.currentUser?.email && (
              <div className="mt-1.5 text-[11px] text-slate-500 truncate">{auth.currentUser.email}</div>
            )}
          </div>
          <button className="md:hidden text-slate-400 hover:text-white" onClick={() => setIsMobileMenuOpen(false)}><X size={22}/></button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {currentUser === 'admin' ? (
            <>
              <NavItem tab="dashboard" icon={LayoutDashboard} label="대시보드" />
              <NavItem tab="approvals" icon={CheckCircle} label="승인 대기 / 관리" badge={requestStatusSummary.pendingCount} badgeTone={requestStatusSummary.pendingCount === 0 ? 'slate' : pendingRequestCompletenessSummary.hasIncomplete ? 'rose' : 'emerald'} />
              <NavItem tab="admin_inventory" icon={ClipboardList} label="재고 현황" />
              <NavItem tab="history" icon={ArrowRightLeft} label="반출입 기록 조회" />
              <NavItem tab="inspection" icon={ClipboardCheck} label="월간 점검 · 보고" />
              <div className="pt-3 mt-3 border-t border-slate-800" />
              <NavItem tab="notices" icon={Megaphone} label="공지사항 관리" />
              <NavItem tab="masterData" icon={Database} label="기초 데이터 관리" />
            </>
          ) : (
            <>
              <NavItem tab="request" icon={PackagePlus} label="반출/반입 신청" />
              <NavItem tab="my_requests" icon={History} label="신청 현황" />
              <NavItem tab="public_status" icon={FlaskConical} label="위험물 보관 현황" />
            </>
          )}
        </nav>

        <div className="p-3 border-t border-slate-800 space-y-2">
          <div className="flex items-center gap-2 px-3 text-[11px] text-slate-500">
            <span className={`w-2 h-2 rounded-full ${syncStatus.dot}`}></span>{syncStatus.label}
          </div>
          <button onClick={handleLogout} className="w-full flex items-center gap-2 text-slate-400 hover:text-white px-3 py-2 rounded-xl hover:bg-slate-800 transition text-sm">
            <LogOut size={16} /> 로그아웃
          </button>
        </div>
      </div>
    </>
  );

  // 방금 신청한 내역 → 캘린더 알림 추가 안내 카드 (신청서·신청 현황 화면 상단)
  const renderCalendarBanner = () => {
    if (recentSubmissions.length === 0) return null;
    const events = groupCalendarEvents(recentSubmissions);
    const closedDays = recentSubmissions.filter(item => !getStorageHours(item.storage, item.actionDate));
    return (
      <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 md:p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-bold text-indigo-900 flex items-center gap-2"><Bell size={18} className="text-indigo-600" /> 방문 일정을 캘린더에 추가하세요</div>
            <p className="text-xs text-indigo-700 mt-1">추가해 두면 저장소 운영 시작 {CALENDAR_ALARM_MINUTES}분 전에 휴대폰·PC 캘린더가 알림을 보내줍니다.</p>
          </div>
          <button type="button" onClick={() => setRecentSubmissions([])} className="text-indigo-400 hover:text-indigo-700" aria-label="닫기"><X size={18} /></button>
        </div>
        <div className="mt-3 space-y-2">
          {events.map(ev => (
            <div key={`${ev.date}_${ev.storage}`} className="rounded-xl bg-white border border-indigo-100 p-3 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="font-bold text-slate-800">{formatDateWithWeekday(ev.date)} {ev.hours.start}~{ev.hours.end}</div>
                <div className="text-xs text-slate-500 mt-0.5">{ev.storage} {ev.hours.room} · {ev.lines.join(', ')}</div>
              </div>
              <div className="flex gap-2 flex-shrink-0">
                <button type="button" onClick={() => downloadIcsFile([ev])} className="flex-1 sm:flex-none px-3 py-2 rounded-lg bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700">📅 캘린더에 추가</button>
                <a href={buildGoogleCalendarUrl(ev)} target="_blank" rel="noopener noreferrer" className="flex-1 sm:flex-none px-3 py-2 rounded-lg border border-indigo-200 bg-white text-indigo-700 text-sm font-bold hover:bg-indigo-50 text-center">Google 캘린더</a>
              </div>
            </div>
          ))}
          {closedDays.length > 0 && (
            <div className="text-xs font-bold text-rose-600">운영하지 않는 날(주말 등)로 신청된 {closedDays.length}건은 캘린더에 추가할 수 없습니다. 예정일을 확인해주세요.</div>
          )}
        </div>
      </div>
    );
  };

  const renderRequestFormScreen = () => {
    const storages = [...STORAGE_NAMES].sort();
    const filteredLabs = labs.filter(l => l.storage === requestForm.storage).sort((a,b) => a.name.localeCompare(b.name, 'ko'));
    const isPreset = requestForm.bottleSize > 0;
    const isIn = requestForm.type === 'IN';
    const isOut = requestForm.type === 'OUT';
    // 선택한 실험실의 보관 현황
    const labStock = getLabStock(requestForm.storage, requestForm.labName);
    const labStockKeys = new Set(labStock.map(group => group.key));
    const restrictToStock = isOut && !!requestForm.labName;
    const selectedChemKey = requestForm.chemicalName ? resolveChemicalKey(requestForm.chemicalName) : '';
    const selectedStock = selectedChemKey ? labStock.find(group => group.key === selectedChemKey) : null;
    const outCheck = checkOutRequestStock(requestForm);
    const stockTextOf = (group) => formatUnitTotals(group.totals);
    const bottleHintOf = (group) => {
      const withBottle = group.items.filter(item => Number(item.bottleSize) > 0 && item.bottleUnit);
      if (withBottle.length !== group.items.length || withBottle.length === 0) return '';
      const sizes = new Set(withBottle.map(item => `${item.bottleSize}${item.unit}${item.bottleUnit}`));
      if (sizes.size !== 1) return '';
      const first = withBottle[0];
      return formatBottleText(withBottle.reduce((sum, item) => sum + Number(item.amount), 0), first.unit, first.bottleSize, first.bottleUnit);
    };
    const selectStockChemical = (group) => {
      const chem = findChemicalByAnyName(group.name);
      setRequestForm({ ...requestForm, chemicalName: getPreferredChemicalLabel(chem?.name || group.name), chemType: chem?.type || requestForm.chemType, cas: chem?.cas || requestForm.cas, manufacturer: group.manufacturers.length === 1 ? group.manufacturers[0] : requestForm.manufacturer });
    };
    const filteredChemicals = (requestForm.chemicalName
      ? chemicals.filter(chem => matchesChemicalKeyword(chem.name, requestForm.chemicalName))
      : [...chemicals])
      .filter(chem => !restrictToStock || labStockKeys.has(resolveChemicalKey(chem.name)))
      .sort((a,b) => a.name.localeCompare(b.name));
    const formUnit = isPreset ? 'L' : (requestForm.unit || 'L');
    const summaryAmount = roundQty(requestForm.amount);
    const summaryBottle = isPreset && Number(requestForm.bottleCount) > 0
      ? `${requestForm.bottleSize}L × ${requestForm.bottleCount}${requestForm.bottleUnit}`
      : (Number(requestForm.directSize) > 0 && Number(requestForm.directCount) > 0
          ? `${formatQty(requestForm.directSize)}${formUnit} × ${requestForm.directCount}${requestForm.directUnit}`
          : '');
    const missing = [
      !requestForm.storage && '저장소',
      !requestForm.labName && '실험실',
      !requestForm.chemicalName && '물질명',
      !(summaryAmount > 0) && '수량',
      !requestForm.manufacturer && '제조사',
    ].filter(Boolean);
    const submitBlocked = !!outCheck;
    const selectedDayHours = getStorageHours(requestForm.storage, requestForm.actionDate);
    const sectionClass = 'rounded-2xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm';
    const SectionTitle = ({ no, title, hint }) => (
      <div className="flex items-baseline gap-2 mb-3">
        <span className="w-6 h-6 rounded-full bg-slate-800 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">{no}</span>
        <h3 className="font-bold text-slate-800">{title}</h3>
        {hint && <span className="text-xs text-slate-400">{hint}</span>}
      </div>
    );
    const inputClass = 'w-full border border-slate-300 p-3 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400';

    return (
      <div className="max-w-3xl mx-auto space-y-4 pb-6">
        <div className="hidden md:block">
          <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2"><PackagePlus className="text-blue-600" /> 위험물 반출/반입 신청</h2>
          <p className="text-sm text-slate-500 mt-1">순서대로 입력한 뒤 아래 '신청 내용 확인'에서 한 번 더 확인하고 신청하세요.</p>
        </div>
        {renderCalendarBanner()}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={() => setShowForeignHelp(v => !v)} className="flex items-center gap-2 text-sm font-bold text-slate-700" aria-expanded={showForeignHelp}>
              <Globe2 size={16} className="text-blue-600" /> Foreign student help
              <ChevronRight size={16} className={`text-slate-400 transition-transform ${showForeignHelp ? 'rotate-90' : ''}`} />
            </button>
            {showForeignHelp && <div className="inline-flex rounded-lg bg-white p-1 border shadow-sm">
              {Object.entries(EXPLANATION_COPY).map(([key, info]) => (
                <button key={key} type="button" onClick={() => setUiLang(key)}
                  className={`px-3 py-1 rounded-md text-xs font-bold transition ${uiLang === key ? 'bg-blue-600 text-white shadow' : 'text-slate-500 hover:bg-slate-100'}`}>
                  {info.label}
                </button>
              ))}
            </div>}
          </div>
          {showForeignHelp && <p className="mt-2 text-xs text-slate-600 leading-5"><b>{EXPLANATION_COPY[uiLang].title}:</b> {EXPLANATION_COPY[uiLang].body}</p>}
        </div>

        {/* 1. 기본 정보 */}
        <section className={sectionClass}>
          <SectionTitle no="1" title="기본 정보" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-slate-700">신청 유형</label>
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                {['IN', 'OUT'].map(t => (
                  <button key={t} type="button" onClick={() => setRequestForm({...requestForm, type: t})}
                    className={`py-2.5 rounded-lg text-sm font-bold transition ${requestForm.type === t ? (t === 'IN' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-rose-600 text-white shadow-sm') : 'text-slate-500 hover:text-slate-700'}`}>
                    {t === 'IN' ? '반입 (입고)' : '반출 (출고)'}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-slate-700">반출입 예정일</label>
              <div className="flex gap-2">
                <input type="date" className={inputClass} value={requestForm.actionDate} onChange={(e) => setRequestForm({...requestForm, actionDate: e.target.value})} />
                <button type="button" onClick={() => setRequestForm({...requestForm, actionDate: getTodayString()})} className="px-3 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold hover:bg-slate-200 whitespace-nowrap">오늘</button>
                <button type="button" onClick={() => setRequestForm({...requestForm, actionDate: getDateDaysAgoString(-1)})} className="px-3 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold hover:bg-slate-200 whitespace-nowrap">내일</button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-slate-700">저장소 <span className="text-rose-500">*</span></label>
              <select className={inputClass} value={requestForm.storage} onChange={(e) => setRequestForm({...requestForm, storage: e.target.value, labName: '', ext: ''})}>
                <option value="">선택해주세요</option>
                {storages.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-bold text-slate-700">실험실 <span className="text-rose-500">*</span></label>
              <select className={inputClass} value={requestForm.labName} onChange={(e) => { const lab = labs.find(l => l.name === e.target.value); setRequestForm({...requestForm, labName: e.target.value, ext: lab ? lab.ext : ''}); if (e.target.value) saveMyLab(requestForm.storage, e.target.value); }} disabled={!requestForm.storage}>
                <option value="">{requestForm.storage ? '실험실을 선택하세요' : '저장소를 먼저 선택하세요'}</option>
                {filteredLabs.map(l => <option key={l.id} value={l.name}>{l.name}</option>)}
              </select>
              <span className="text-xs text-slate-500">
                {requestForm.ext && <>내선번호 {requestForm.ext} · </>}
                {myLab && myLab.labName === requestForm.labName && myLab.storage === requestForm.storage
                  ? <span className="text-emerald-600 font-bold">✓ 이 기기에 기억된 실험실</span>
                  : '선택하면 이 기기에 기억됩니다'}
              </span>
            </div>
          </div>
        </section>

        {/* 실험실 보관 현황 */}
        {requestForm.labName && (
          <section className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 md:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h3 className="font-bold text-slate-800 flex items-center gap-2"><FlaskConical size={18} className="text-blue-600" /> {requestForm.labName} 보관 현황</h3>
              <span className="text-xs text-slate-500">{labStock.length > 0 ? `${labStock.length}종 보관 중 · 누르면 물질이 선택됩니다` : ''}</span>
            </div>
            {labStock.length === 0 ? (
              <div className="rounded-xl bg-white border border-slate-200 px-4 py-3 text-sm text-slate-500">
                현재 {requestForm.storage}에 보관 중인 물질이 없습니다.{isOut && <span className="block mt-1 font-bold text-rose-600">반출할 물질이 없어 반출 신청을 할 수 없습니다.</span>}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-1">
                {labStock.map(group => {
                  const isSelected = group.key === selectedChemKey;
                  const bottleHint = bottleHintOf(group);
                  return (
                    <button key={group.key} type="button" onClick={() => selectStockChemical(group)}
                      className={`text-left rounded-xl border px-3 py-2.5 transition ${isSelected ? 'border-blue-500 bg-white ring-2 ring-blue-200' : 'border-slate-200 bg-white hover:border-blue-300'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-bold text-sm text-slate-800">{group.name}</span>
                        <span className="text-sm font-bold text-blue-700 whitespace-nowrap">{stockTextOf(group)}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        선반 {group.shelves.join(', ')}{bottleHint ? ` · ${bottleHint}` : ''}{group.manufacturers.length > 0 ? ` · ${group.manufacturers.join(', ')}` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 2. 물질 */}
        <section className={sectionClass}>
          <SectionTitle no="2" title="물질 선택" hint="한글·영문 모두 검색됩니다" />
          <div className="flex flex-wrap gap-2 mb-3">
            {QUICK_CHEMICAL_BUTTONS.map(btn => {
              const matched = [btn.label, ...btn.names].some(name => normalizeChemicalKey(requestForm.chemicalName) === normalizeChemicalKey(name));
              const notInStock = restrictToStock && !btn.names.some(name => labStockKeys.has(resolveChemicalKey(name)));
              return (
                <button key={btn.label} type="button" onClick={() => applyQuickChemical(btn.names)} disabled={notInStock}
                  title={notInStock ? '이 실험실에 보관 중이지 않은 물질입니다' : undefined}
                  className={`px-3 py-1.5 rounded-full text-xs md:text-sm font-bold border transition disabled:opacity-35 disabled:cursor-not-allowed disabled:line-through ${matched ? 'bg-blue-600 text-white border-blue-600 shadow' : 'bg-white text-slate-600 border-slate-200 hover:border-blue-300 hover:text-blue-700'}`}>
                  {btn.label}
                </button>
              );
            })}
          </div>
          <div className="relative">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input type="text" className={inputClass}
                  placeholder="물질명 검색 (예: 아세톤, acetone)"
                  value={requestForm.chemicalName}
                  onChange={(e) => { setRequestForm({...requestForm, chemicalName: e.target.value}); setIsChemDropdownOpen(true); }}
                  onFocus={() => setIsChemDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setIsChemDropdownOpen(false), 200)}
                />
                {isChemDropdownOpen && (
                  <div className="absolute top-full left-0 right-0 bg-white border rounded-xl shadow-xl mt-1 max-h-64 overflow-y-auto z-10">
                    {filteredChemicals.length > 0 ? filteredChemicals.map((chem) => (
                      <button key={chem.id || chem.name}
                        className="w-full text-left p-3 hover:bg-blue-50 text-sm border-b last:border-b-0 flex justify-between items-center"
                        onMouseDown={(e) => { e.preventDefault(); setRequestForm({...requestForm, chemicalName: getPreferredChemicalLabel(chem.name), chemType: chem.type, cas: chem.cas}); setIsChemDropdownOpen(false); }}>
                        <span className="font-bold text-slate-700">{getPreferredChemicalLabel(chem.name)}</span>
                        <span className="text-xs text-slate-400 bg-slate-100 px-2 py-0.5 rounded">{chem.type}</span>
                      </button>
                    )) : (
                      <div className="p-3 text-slate-400 text-sm text-center">{restrictToStock ? '이 실험실에 보관 중인 물질 중 검색 결과가 없습니다.' : '검색 결과가 없습니다. 직접 입력하세요.'}</div>
                    )}
                  </div>
                )}
              </div>
              <button type="button" className="bg-slate-800 text-white px-4 rounded-xl hover:bg-slate-900 flex items-center" onClick={() => setIsChemDropdownOpen(!isChemDropdownOpen)} title="물질 목록 열기"><Search size={16}/></button>
            </div>
          </div>
          {requestForm.labName && requestForm.chemicalName && (
            selectedStock ? (
              <div className="mt-2 text-sm text-slate-600">이 실험실 보유량: <b className="text-blue-700">{stockTextOf(selectedStock)}</b> <span className="text-slate-400">(선반 {selectedStock.shelves.join(', ')})</span></div>
            ) : (
              <div className={`mt-2 text-sm font-bold ${isOut ? 'text-rose-600' : 'text-slate-500'}`}>
                {isOut ? '이 실험실에는 이 물질이 없어 반출할 수 없습니다.' : '이 실험실에 아직 보관 중이지 않은 물질입니다. (새로 반입)'}
              </div>
            )
          )}
          {restrictToStock && <p className="mt-2 text-xs text-slate-400">반출은 이 실험실에 보관 중인 물질만 선택할 수 있습니다.</p>}
        </section>

        {/* 3. 수량 */}
        <section className={sectionClass}>
          <SectionTitle no="3" title="수량" />
          <div className="grid grid-cols-3 gap-2 mb-4">
            {[
              { label: '🍶 4L 병', size: 4, unit: '병' },
              { label: '🥫 18L 캔', size: 18, unit: '캔' },
              { label: '✏️ 직접 입력', size: 0, unit: '' },
            ].map(opt => (
              <button key={opt.label} type="button"
                onClick={() => setRequestForm({...requestForm, bottleSize: opt.size, bottleUnit: opt.unit, bottleCount: '', amount: '', directSize: '', directCount: '', unit: opt.size > 0 ? 'L' : requestForm.unit})}
                className={`py-2.5 px-2 rounded-xl text-sm font-bold border-2 transition ${requestForm.bottleSize === opt.size && requestForm.bottleUnit === opt.unit ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'}`}>
                {opt.label}
              </button>
            ))}
          </div>

          {isPreset ? (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-bold text-slate-700">
                {requestForm.bottleUnit} 수 <span className="text-slate-400 font-normal text-xs">(1{requestForm.bottleUnit} = {requestForm.bottleSize}L)</span>
              </label>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => { const n = Math.max(1, (Number(requestForm.bottleCount) || 0) - 1); setRequestForm({...requestForm, bottleCount: String(n), amount: String(roundQty(requestForm.bottleSize * n))}); }} className="w-12 h-12 rounded-xl bg-slate-100 text-xl font-bold text-slate-600 hover:bg-slate-200">−</button>
                <input type="number" min="1" inputMode="numeric" className={`${inputClass} text-center text-lg font-bold`}
                  placeholder="0" value={requestForm.bottleCount}
                  onChange={(e) => setRequestForm({...requestForm, bottleCount: e.target.value, amount: String(roundQty(requestForm.bottleSize * Number(e.target.value)) || '')})} />
                <button type="button" onClick={() => { const n = (Number(requestForm.bottleCount) || 0) + 1; setRequestForm({...requestForm, bottleCount: String(n), amount: String(roundQty(requestForm.bottleSize * n))}); }} className="w-12 h-12 rounded-xl bg-slate-100 text-xl font-bold text-slate-600 hover:bg-slate-200">+</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-[1fr_24px_1fr] items-end gap-2">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-slate-600">1개당 용량</label>
                  <div className="flex gap-1">
                    <input type="number" min="0" step="0.1" inputMode="decimal" className={`${inputClass} min-w-0`} placeholder="2.5"
                      value={requestForm.directSize}
                      onChange={e => {
                        const sz = e.target.value;
                        const cnt = Number(requestForm.directCount) || 0;
                        setRequestForm({...requestForm, directSize: sz, amount: sz && cnt > 0 ? String(roundQty(Number(sz) * cnt)) : requestForm.amount});
                      }} />
                    <select className="border border-slate-300 p-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 w-20 focus:outline-none flex-shrink-0"
                      value={requestForm.unit} onChange={e => setRequestForm({...requestForm, unit: e.target.value})}>
                      {QTY_UNITS.map(u => <option key={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                <div className="text-lg font-bold text-slate-400 text-center pb-3">×</div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-bold text-slate-600">개수</label>
                  <div className="flex gap-1">
                    <input type="number" min="1" inputMode="numeric" className={`${inputClass} min-w-0`} placeholder="1"
                      value={requestForm.directCount}
                      onChange={e => {
                        const cnt = e.target.value;
                        const sz = Number(requestForm.directSize) || 0;
                        setRequestForm({...requestForm, directCount: cnt, amount: cnt && sz > 0 ? String(roundQty(sz * Number(cnt))) : requestForm.amount});
                      }} />
                    <select className="border border-slate-300 p-2 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 w-20 focus:outline-none flex-shrink-0"
                      value={requestForm.directUnit} onChange={e => setRequestForm({...requestForm, directUnit: e.target.value})}>
                      {['병','캔','개','팩','박스'].map(u => <option key={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-bold text-slate-600">총량 <span className="text-slate-400 font-normal">(위에서 자동 계산되며, 직접 입력해도 됩니다)</span></label>
                <div className="flex gap-2 items-center">
                  <input type="number" min="0" step="0.1" inputMode="decimal" className={inputClass} placeholder="총량"
                    value={requestForm.amount} onChange={e => setRequestForm({...requestForm, amount: e.target.value})} />
                  <span className="px-3 py-3 rounded-xl bg-slate-100 text-slate-600 font-bold text-sm">{formUnit}</span>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 4. 제조사 */}
        <section className={sectionClass}>
          <SectionTitle no="4" title="제조사" />
          <select className={inputClass} value={requestForm.manufacturer} onChange={(e) => setRequestForm({...requestForm, manufacturer: e.target.value})}>
            <option value="">선택해주세요</option>
            {[...manufacturers].sort((a,b) => a.name.localeCompare(b.name, 'ko')).map((m) => (
              <option key={m.id || m.name} value={m.name}>{m.name}</option>
            ))}
          </select>
        </section>

        {/* 신청 내용 확인 */}
        <section className={`rounded-2xl border-2 p-4 md:p-5 ${isIn ? 'border-emerald-200 bg-emerald-50/50' : 'border-rose-200 bg-rose-50/50'}`}>
          <div className="text-xs font-bold text-slate-500 mb-2">신청 내용 확인</div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <TypeBadge type={requestForm.type} />
            <span className="font-bold text-slate-800">{requestForm.chemicalName || '물질 미선택'}</span>
            <span className="text-slate-400">·</span>
            <span className="font-bold text-blue-700">{summaryAmount > 0 ? `${formatQty(summaryAmount)}${formUnit}` : '수량 미입력'}</span>
            {summaryBottle && <span className="text-slate-500">({summaryBottle})</span>}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            {requestForm.actionDate || '-'} · {requestForm.storage || '저장소 미선택'} · {requestForm.labName || '실험실 미선택'} · {requestForm.manufacturer || '제조사 미선택'}
          </div>
          {requestForm.storage && requestForm.actionDate && (
            selectedDayHours ? (
              <div className="mt-1.5 text-xs font-bold text-indigo-700">🕐 {formatDateWithWeekday(requestForm.actionDate)} {requestForm.storage} {selectedDayHours.room} 운영시간 {selectedDayHours.start}~{selectedDayHours.end}</div>
            ) : (
              <div className="mt-1.5 text-xs font-bold text-rose-600">⚠ {formatDateWithWeekday(requestForm.actionDate)}은(는) 저장소를 운영하지 않는 날입니다. 예정일을 확인해주세요.</div>
            )
          )}
          {missing.length > 0 && (
            <div className="mt-2 text-xs font-bold text-rose-600">아직 입력하지 않은 항목: {missing.join(', ')}</div>
          )}
          {outCheck && (
            <div className="mt-2 rounded-lg bg-rose-100 border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700 whitespace-pre-line">{outCheck.message}</div>
          )}
          <div className="flex flex-col sm:flex-row gap-2 mt-4">
            <button disabled={isSubmitting || submitBlocked} onClick={() => submitRequest(false)} className={`flex-1 py-3.5 rounded-xl font-bold text-base shadow transition active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed text-white ${isIn ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}`}>
              {isSubmitting ? '잠시만 기다려주세요...' : (isIn ? '반입 신청하기' : '반출 신청하기')}
            </button>
            <button disabled={isSubmitting || submitBlocked} onClick={() => submitRequest(true)} className={`sm:w-auto px-4 py-3.5 rounded-xl font-bold text-sm border-2 bg-white transition active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed ${isIn ? 'border-emerald-600 text-emerald-700 hover:bg-emerald-50' : 'border-rose-600 text-rose-700 hover:bg-rose-50'}`}>
              {isSubmitting ? '저장 중...' : '＋ 신청 후 다른 물질 이어서'}
            </button>
          </div>
        </section>
      </div>
    );
  };

  const renderDashboardScreen = () => {
    const storages = ['제1과학기술관', '제1공학관', '동물실험동'];
    const currentStorageData = inventory.filter(i => i.storage === dashboardTab && Number(i.amount) > 0);

    const rows = [
        { class: 'Ι', type: '특수인화물', designated: 50 },
        { class: 'Ⅱ', type: '1석유류(비)', designated: 200 },
        { class: '', type: '1석유류(수)', designated: 400 },
        { class: '', type: '알코올류', designated: 400 },
        { class: 'Ⅲ', type: '2석유류(비)', designated: 1000 },
        { class: '', type: '2석유류(수)', designated: 2000 },
        { class: '', type: '3석유류(비)', designated: 2000 },
        { class: '', type: '3석유류(수)', designated: 4000 },
        { class: 'Ⅳ', type: '4석유류', designated: 6000 },
        { class: '', type: '동식물유', designated: 10000 },
        { class: '화관법', type: '유독물질', designated: 0 },
        { class: '', type: '해당없음', designated: 0 },
    ];
    const rowTypes = new Set(rows.map(r => r.type));

    // ✅ 보유량은 L 기준으로 환산해서 합산 (500mL → 0.5L). kg/g 단위 품목은 L와 더할 수 없으므로 따로 표시
    const currentAmounts = {};
    const excludedItems = [];
    currentStorageData.forEach(item => {
        const type = getResolvedChemicalType(item, chemicals) || '미지정';
        const { base, factor } = getUnitInfo(item.unit);
        if (base !== 'L' || !rowTypes.has(type)) {
            excludedItems.push({ item, type, reason: base !== 'L' ? `${item.unit} 단위` : `성상 '${type}'` });
            return;
        }
        currentAmounts[type] = roundQty((currentAmounts[type] || 0) + Number(item.amount) * factor);
    });

    let totalLicensedMultiple = 0;
    let totalCurrentMultiple = 0;

    const tableData = rows.map(row => {
        const licensed = LICENSED_SPECS[dashboardTab]?.[row.type] || 0;
        const licensedMultiple = (row.designated > 0 && licensed > 0) ? (licensed / row.designated) : 0;
        const current = currentAmounts[row.type] || 0;
        const currentMultiple = (row.designated > 0 && current > 0) ? (current / row.designated) : 0;
        const usageRate = licensed > 0 ? current / licensed : null;

        totalLicensedMultiple += licensedMultiple;
        totalCurrentMultiple += currentMultiple;

        return { ...row, licensed, licensedMultiple, current, currentMultiple, usageRate };
    });

    const totalCurrentAmount = roundQty(tableData.reduce((sum, row) => sum + (row.current || 0), 0));
    const totalUsageRate = totalLicensedMultiple > 0 ? totalCurrentMultiple / totalLicensedMultiple : 0;
    const usageTone = (rate) => rate === null ? 'text-slate-300' : rate > 1 ? 'text-red-600' : rate >= 0.8 ? 'text-amber-600' : 'text-emerald-600';
    const overRows = tableData.filter(row => row.usageRate !== null && row.usageRate > 1);
    const pendingIncomplete = pendingRequestCompletenessSummary.incompleteCount;

    return (
      <div className="space-y-6">
        <h2 className="hidden md:flex text-2xl font-bold text-slate-800 items-center gap-2"><LayoutDashboard className="text-blue-600" /> 대시보드</h2>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button type="button" onClick={() => navigateTo('approvals')} className="text-left bg-white p-4 md:p-5 rounded-2xl shadow-sm border border-slate-200 hover:border-orange-300 transition">
             <div className="text-slate-500 text-xs font-bold mb-1">승인 대기</div>
             <p className="text-3xl font-bold text-orange-600">{requestStatusSummary.pendingCount}<span className="text-sm font-normal text-slate-400 ml-1">건</span></p>
             <div className="text-[11px] mt-1 text-slate-400">{pendingIncomplete > 0 ? <span className="text-rose-600 font-bold">보완 필요 {pendingIncomplete}건</span> : '눌러서 승인 화면으로'}</div>
          </button>
          <button type="button" onClick={() => navigateTo('admin_inventory')} className="text-left bg-white p-4 md:p-5 rounded-2xl shadow-sm border border-slate-200 hover:border-blue-300 transition">
            <div className="text-slate-500 text-xs font-bold mb-1">보관 품목</div>
            <p className="text-3xl font-bold text-slate-800">{inventory.filter(i => Number(i.amount) > 0).length}<span className="text-sm font-normal text-slate-400 ml-1">건</span></p>
            <div className="text-[11px] mt-1 text-slate-400">전체 저장소 재고 행 수</div>
          </button>
          <div className="bg-white p-4 md:p-5 rounded-2xl shadow-sm border border-slate-200">
             <div className="text-slate-500 text-xs font-bold mb-1">등록 실험실</div>
             <p className="text-3xl font-bold text-slate-800">{labs.length}<span className="text-sm font-normal text-slate-400 ml-1">곳</span></p>
          </div>
          <div className={`p-4 md:p-5 rounded-2xl shadow-sm border ${overRows.length > 0 ? 'bg-red-50 border-red-200' : 'bg-white border-slate-200'}`}>
             <div className="text-slate-500 text-xs font-bold mb-1">{dashboardTab} 허가량 대비</div>
             <p className={`text-3xl font-bold ${usageTone(totalUsageRate)}`}>{Math.round(totalUsageRate * 100)}<span className="text-sm font-normal text-slate-400 ml-1">%</span></p>
             <div className="text-[11px] mt-1 text-slate-400">{overRows.length > 0 ? <span className="text-red-600 font-bold">허가량 초과 {overRows.length}개 품명</span> : '보유배수 ÷ 허가배수'}</div>
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
            <div className="flex border-b border-slate-200 bg-slate-50 overflow-x-auto">
                {storages.map(storage => (
                    <button key={storage} onClick={() => setDashboardTab(storage)}
                        className={`flex-1 min-w-[110px] py-3.5 text-sm font-bold text-center transition whitespace-nowrap ${dashboardTab === storage ? 'bg-white text-blue-600 border-b-2 border-b-blue-600' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700'}`}>
                        {storage}
                    </button>
                ))}
            </div>

            <div className="p-4 md:p-6">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-2 mb-4">
                    <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                        <Database className="text-blue-600" size={18}/> {dashboardTab} 실시간 현황표
                    </h3>
                    <div className="px-3 py-1.5 bg-slate-100 rounded-lg flex items-center gap-2 text-sm">
                        <span className="text-slate-600 font-bold">총 보유배수</span>
                        <span className={`font-bold ${usageTone(totalUsageRate)}`}>{totalCurrentMultiple.toFixed(3)}배</span>
                        <span className="text-slate-400">/ 허가 {totalLicensedMultiple.toFixed(2)}배</span>
                    </div>
                </div>

                <div className="overflow-x-auto border rounded-xl">
                    <table className="w-full text-sm text-left whitespace-nowrap">
                        <thead className="bg-slate-50 text-slate-600 border-b text-xs">
                            <tr>
                                <th className="p-3 border-r text-center w-16">구분</th>
                                <th className="p-3 border-r text-center">품명</th>
                                <th className="p-3 border-r text-right">지정수량(L)</th>
                                <th className="p-3 border-r text-right">허가량(L)</th>
                                <th className="p-3 border-r text-right">허가배수</th>
                                <th className="p-3 border-r text-right">보유량(L)</th>
                                <th className="p-3 border-r text-right">보유배수</th>
                                <th className="p-3 text-right">허가량 대비</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-slate-700">
                            {tableData.map((row) => (
                                <tr key={row.type} className={row.usageRate !== null && row.usageRate > 1 ? 'bg-red-50' : 'hover:bg-slate-50'}>
                                    <td className="p-3 border-r text-center font-bold">{row.class}</td>
                                    <td className="p-3 border-r text-center">{row.type}</td>
                                    <td className="p-3 border-r text-right text-slate-500">{row.designated > 0 ? row.designated.toLocaleString() : ''}</td>
                                    <td className="p-3 border-r text-right">{row.licensed > 0 ? row.licensed.toLocaleString() : ''}</td>
                                    <td className="p-3 border-r text-right">{row.licensedMultiple > 0 ? row.licensedMultiple.toFixed(2) : ''}</td>
                                    <td className="p-3 border-r text-right font-bold text-blue-600">{formatQty(row.current)}</td>
                                    <td className={`p-3 border-r text-right font-bold ${row.currentMultiple > 0 ? 'text-slate-800' : 'text-slate-300'}`}>
                                        {row.currentMultiple > 0 ? row.currentMultiple.toFixed(4) : '0'}
                                    </td>
                                    <td className={`p-3 text-right font-bold ${usageTone(row.usageRate)}`}>{row.usageRate === null ? '-' : `${Math.round(row.usageRate * 100)}%`}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot className="bg-slate-50 border-t font-bold text-slate-800">
                            <tr>
                                <td colSpan="4" className="p-3 border-r text-center">합계</td>
                                <td className="p-3 border-r text-right">{totalLicensedMultiple.toFixed(2)}</td>
                                <td className="p-3 border-r text-right font-bold text-blue-600">{formatQty(totalCurrentAmount)}</td>
                                <td className={`p-3 border-r text-right ${usageTone(totalUsageRate)}`}>{totalCurrentMultiple.toFixed(4)}</td>
                                <td className={`p-3 text-right ${usageTone(totalUsageRate)}`}>{Math.round(totalUsageRate * 100)}%</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>

                {excludedItems.length > 0 && (
                  <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                    <div className="font-bold mb-1">표에 합산되지 않은 품목 {excludedItems.length}건</div>
                    <div className="leading-5">
                      kg·g 단위이거나 성상이 표의 품명에 없는 품목입니다. 성상이 '미지정'이면 재고 현황에서 정보를 수정해주세요.
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {excludedItems.slice(0, 12).map(({ item, reason }) => (
                        <span key={item.id} className="px-2 py-0.5 rounded-full bg-white border border-amber-200">{item.chemicalName} {formatQty(item.amount)}{item.unit || 'L'} · {reason}</span>
                      ))}
                      {excludedItems.length > 12 && <span className="px-2 py-0.5">외 {excludedItems.length - 12}건</span>}
                    </div>
                  </div>
                )}
            </div>
        </div>
      </div>
    );
  };

  const renderAdminInventoryScreen = () => {
    const allStorages = [...new Set(inventory.map(i => i.storage).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'));
    const allLabs = [...new Set(inventory.filter(i => invFilter.storage === 'All' || i.storage === invFilter.storage).map(i => i.labName).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'));
    const allChemTypes = [...new Set(inventory.map(i => getResolvedChemicalType(i, chemicals)).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'));
    const allManufacturers = [...new Set(inventory.map(i => getManufacturerName(i.manufacturer)).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'));

    const filteredInv = inventory.filter(i => {
      const activeAmount = Number(i.amount) > 0;
      const matchStorage = invFilter.storage === 'All' || i.storage === invFilter.storage;
      const matchLab = invFilter.labName === 'All' || i.labName === invFilter.labName;
      const matchManufacturer = invFilter.manufacturer === 'All' || getManufacturerName(i.manufacturer) === invFilter.manufacturer;
      const matchChemical = !chemNameDebounced || matchesChemicalKeyword(i.chemicalName, chemNameDebounced);
      const chemType = getResolvedChemicalType(i, chemicals);
      const matchType = invFilter.chemType === 'All' || chemType === invFilter.chemType;
      return activeAmount && matchStorage && matchLab && matchManufacturer && matchChemical && matchType;
    }).sort((a,b) => {
      const dir = invSort.dir === 'asc' ? 1 : -1;
      const key = invSort.key;
      const getVal = item => String(item[key] || '');
      return getVal(a).localeCompare(getVal(b), 'ko', {numeric: true}) * dir;
    });

    const filteredTotals = sumByBaseUnit(filteredInv);
    const filteredTotalText = formatUnitTotals(filteredTotals);
    const filteredLabCount = new Set(filteredInv.map(item => item.labName).filter(Boolean)).size;
    const filteredChemCount = new Set(filteredInv.map(item => item.chemicalName).filter(Boolean)).size;

    const toggleSort = (key) => setInvSort(prev => ({ key, dir: prev.key === key && prev.dir === 'asc' ? 'desc' : 'asc' }));
    const sortIcon = (key) => invSort.key === key ? (invSort.dir === 'asc' ? ' ▲' : ' ▼') : ' ⇅';
    const resetInventoryFilter = () => setInvFilter({ storage: 'All', labName: 'All', manufacturer: 'All', chemicalName: '', chemType: 'All' });

    const downloadInventoryCSV = () => {
      const header = "저장소,실험실,선반,물질명,CAS No.,성상,수량,단위,병/캔정보,제조사,최근보정일,보정차이,보정사유,최근수정일,수정사유\n";
      const rows = filteredInv.map(i => {
        const chem = chemicals.find(c => c.name === i.chemicalName);
        const cas = (chem ? chem.cas : i.cas) || '-';
        const ct = getResolvedChemicalType(i, chemicals);
        const bottleInfo = formatBottleText(i.amount, i.unit, i.bottleSize, i.bottleUnit) || '-';
        return [
          csvEscapeText(i.storage), csvEscapeText(i.labName), csvEscapeText(i.shelf||'미지정'), csvEscapeText(i.chemicalName), csvEscapeExcelText(cas), csvEscapeText(ct), csvEscapeNumber(i.amount), csvEscapeText(i.unit), csvEscapeText(bottleInfo), csvEscapeText(getManufacturerName(i.manufacturer)),
          csvEscapeText(formatAdminDateTime(i.lastAdjustedAt)), csvEscapeNumber(i.lastAdjustedDelta), csvEscapeText(i.lastAdjustedReason || '-'), csvEscapeText(formatAdminDateTime(i.lastEditedAt)), csvEscapeText(i.lastEditReason || '-')
        ].join(',');
      }).join("\n");
      const summary = invExportIncludeSummary
        ? `

요약,검색건수,${filteredInv.length}
요약,총량(L),${formatQty(filteredTotals.L || 0).replace(/,/g, '')}
요약,총량(kg),${formatQty(filteredTotals.kg || 0).replace(/,/g, '')}
요약,실험실수,${filteredLabCount}
요약,물질수,${filteredChemCount}`
        : '';
      downloadCSV(header + rows + summary, `재고현황_${getTodayString()}.csv`);
    };

    return (
      <div className="space-y-4 md:space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2">
            <ClipboardList className="text-blue-600" /> 재고 현황
          </h2>
          <button
            onClick={downloadInventoryCSV}
            className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg text-sm font-bold shadow transition">
            <Download size={16}/> 재고 현황 CSV
          </button>
        </div>

        {inventoryRoundingTargets.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
            <div className="text-sm text-amber-800">
              <b>수량에 소수점 오차가 있는 재고 {inventoryRoundingTargets.length}건</b>이 있습니다. (예: 0.30000000000000004)
              <div className="text-xs text-amber-700 mt-0.5">한 번 정리하면 이후에는 저장할 때 자동으로 정리됩니다.</div>
            </div>
            <button onClick={handleCleanupInventoryRounding} className="self-start sm:self-auto px-4 py-2 rounded-lg bg-amber-600 text-white text-sm font-bold hover:bg-amber-700 whitespace-nowrap">지금 정리하기</button>
          </div>
        )}

        {/* 모바일: 숫자 카드 대신 한 줄 요약 */}
        <div className="md:hidden rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
          <b>{filteredInv.length}건</b> · 총량 <b>{filteredTotalText}</b> · 실험실 {filteredLabCount}곳
        </div>
        <div className="hidden md:grid grid-cols-2 xl:grid-cols-4 gap-3">
          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
            <div className="text-xs font-bold text-blue-700">필터 결과 수량 합계</div>
            <div className="mt-1 text-2xl font-bold text-blue-600">{filteredTotalText}</div>
            <div className="mt-1 text-xs text-blue-500">현재 조건으로 합산된 전체 재고량</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">항목 수</div>
            <div className="mt-1 text-2xl font-bold text-slate-800">{filteredInv.length}</div>
            <div className="mt-1 text-xs text-slate-400">필터에 맞는 재고 행 수</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">실험실 수</div>
            <div className="mt-1 text-2xl font-bold text-slate-800">{filteredLabCount}</div>
            <div className="mt-1 text-xs text-slate-400">포함된 실험실 개수</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-bold text-slate-500">물질 수</div>
            <div className="mt-1 text-2xl font-bold text-slate-800">{filteredChemCount}</div>
            <div className="mt-1 text-xs text-slate-400">포함된 물질 종류</div>
          </div>
        </div>

        <div className="bg-white p-4 rounded-xl shadow-sm border">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">저장소</label>
              <select className="border p-2 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500"
                value={invFilter.storage}
                onChange={e => setInvFilter(f => ({...f, storage: e.target.value, labName: 'All'}))}>
                <option value="All">전체 저장소</option>
                {allStorages.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">실험실</label>
              <select className="border p-2 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500"
                value={invFilter.labName}
                onChange={e => setInvFilter(f => ({...f, labName: e.target.value}))}>
                <option value="All">전체 실험실</option>
                {allLabs.map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">제조사</label>
              <select className="border p-2 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500"
                value={invFilter.manufacturer}
                onChange={e => setInvFilter(f => ({...f, manufacturer: e.target.value}))}>
                <option value="All">전체 제조사</option>
                {allManufacturers.map(name => <option key={name} value={name}>{name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">물질명</label>
              <input
                type="text"
                value={invFilter.chemicalName}
                onChange={e => setInvFilter(f => ({...f, chemicalName: e.target.value}))}
                className="border p-2 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500"
                placeholder="한글/영문 검색"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">성상</label>
              <select
                className="border p-2 rounded-lg bg-white text-sm focus:ring-2 focus:ring-blue-500"
                value={invFilter.chemType}
                onChange={e => setInvFilter(f => ({...f, chemType: e.target.value}))}>
                <option value="All">전체 성상</option>
                {allChemTypes.map(type => <option key={type} value={type}>{type}</option>)}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 mt-3 pt-3 border-t">
            <div className="space-y-1">
              <p className="text-sm text-slate-500">검색 결과: <strong className="text-slate-800">{filteredInv.length}건</strong> · 총량 <strong className="text-blue-700">{filteredTotalText}</strong></p>
              <label className="inline-flex items-center gap-2 text-xs text-slate-500">
                <input type="checkbox" checked={invExportIncludeSummary} onChange={e => setInvExportIncludeSummary(e.target.checked)} className="rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                CSV에 필터 합계/건수 요약 함께 내보내기
              </label>
            </div>
            <button
              type="button"
              onClick={resetInventoryFilter}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border bg-slate-50 text-slate-600 text-sm font-bold hover:bg-slate-100">
              <RotateCcw size={14}/> 필터 초기화
            </button>
          </div>
        </div>

        <div className="md:hidden space-y-3">
          {filteredInv.length === 0 ? (
            <div className="bg-white rounded-xl border p-8 text-center text-slate-400">해당 조건의 재고가 없습니다.</div>
          ) : filteredInv.map((item) => {
            const chem = chemicals.find(c => c.name === item.chemicalName);
            const cas = (chem ? chem.cas : item.cas) || '-';
            const ct = getResolvedChemicalType(item, chemicals);
            return (
              <div key={item.id} className="bg-white rounded-xl border shadow-sm p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-800">{item.chemicalName}</div>
                    <div className="text-xs text-slate-500 mt-1">{item.storage} · {item.labName}</div>
                  </div>
                  <span className="text-xs bg-slate-100 text-slate-600 px-2 py-1 rounded font-medium">{ct}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">선반</div><div className="font-bold text-blue-700">{item.shelf || '미지정'}</div></div>
                  <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">CAS</div><div className="font-mono text-xs text-slate-600">{cas}</div></div>
                  <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">수량</div><div className="font-bold text-blue-700">{formatQty(item.amount)}{item.unit || 'L'}</div>{item.bottleSize > 0 && item.bottleUnit && <div className="text-[11px] text-slate-500">{formatBottleText(item.amount, item.unit, item.bottleSize, item.bottleUnit)}</div>}</div>
                  <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">제조사</div><div className="text-slate-600 truncate">{getManufacturerName(item.manufacturer) || '-'}</div></div>
                </div>
                {item.lastAdjustedAt && (
                  <div className="rounded-lg border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                    최근 보정: {formatAdminDateTime(item.lastAdjustedAt)} · {item.lastAdjustedDelta > 0 ? '+' : ''}{formatQty(item.lastAdjustedDelta || 0)}{item.unit || 'L'}
                  </div>
                )}
                {item.lastEditedAt && (
                  <div className="rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                    최근 정보 수정: {formatAdminDateTime(item.lastEditedAt)} · {item.lastEditReason || '-'}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => openShelfMoveModal(item)}
                    className="text-sm px-3 py-2 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition font-bold flex items-center justify-center gap-1"
                    title="다른 선반으로 이동"
                  >
                    <MoveRight size={14}/> 선반 이동
                  </button>
                  <button
                    onClick={() => openInventoryEditModal(item)}
                    className="text-sm px-3 py-2 bg-violet-50 text-violet-700 border border-violet-200 rounded-lg hover:bg-violet-100 transition font-bold flex items-center justify-center gap-1"
                    title="재고 정보 수정"
                  >
                    <Edit2 size={14}/> 정보 수정
                  </button>
                  <button
                    onClick={() => setInvEditModal({ ...item })}
                    className="text-sm px-3 py-2 bg-amber-50 text-amber-700 border border-amber-200 rounded-lg hover:bg-amber-100 transition font-bold flex items-center justify-center gap-1"
                    title="병/캔 단위 설정"
                  >
                    <PackagePlus size={14}/> {item.bottleSize > 0 && item.bottleUnit ? `${item.bottleSize}${item.unit || 'L'} ${item.bottleUnit}` : '용기 설정'}
                  </button>
                  <button
                    onClick={() => openInventoryAdjustModal(item)}
                    className="text-sm px-3 py-2 bg-blue-50 text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-100 transition font-bold flex items-center justify-center gap-1"
                    title="재고 보정"
                  >
                    <RotateCcw size={14}/> 재고 보정
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="hidden md:block bg-white rounded-xl shadow border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left min-w-[980px]">
              <thead className="bg-slate-50 border-b">
                <tr>
                  {[
                    {label:'저장소', key:'storage'},
                    {label:'실험실', key:'labName'},
                    {label:'선반',   key:'shelf'},
                    {label:'물질명', key:'chemicalName'},
                    {label:'CAS No.', key:null},
                    {label:'성상',   key:null},
                    {label:'수량',   key:null},
                    {label:'단위',   key:null},
                    {label:'제조사', key:null},
                    {label:'최근 보정', key:null},
                    {label:'관리', key:null},
                  ].map(({label, key}) => (
                    <th key={label}
                      className={`p-3 text-xs font-bold text-slate-500 tracking-wider whitespace-nowrap select-none ${key ? 'cursor-pointer hover:bg-slate-100 transition' : ''}`}
                      onClick={key ? () => toggleSort(key) : undefined}>
                      {label}{key ? sortIcon(key) : ''}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInv.length === 0 ? (
                  <tr><td colSpan={11} className="p-8 text-center text-slate-400">해당 조건의 재고가 없습니다.</td></tr>
                ) : filteredInv.map((item) => {
                  const chem = chemicals.find(c => c.name === item.chemicalName);
                  const cas = (chem ? chem.cas : item.cas) || '-';
                  const ct = getResolvedChemicalType(item, chemicals);
                  return (
                    <tr key={item.id} className="hover:bg-blue-50 transition">
                      <td className="p-3 text-xs text-slate-500 whitespace-nowrap">{item.storage}</td>
                      <td className="p-3 font-medium text-slate-800 whitespace-nowrap">{item.labName}</td>
                      <td className="p-3 text-blue-600 font-bold whitespace-nowrap">{item.shelf || '미지정'}</td>
                      <td className="p-3 font-bold text-slate-800 whitespace-nowrap">{item.chemicalName}</td>
                      <td className="p-3 text-xs text-slate-400 whitespace-nowrap font-mono">{cas}</td>
                      <td className="p-3 whitespace-nowrap">
                        <span className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-medium">{ct}</span>
                      </td>
                      <td className="p-3 font-bold text-right text-blue-700 whitespace-nowrap">
                        <div>{formatQty(item.amount)}{item.unit || 'L'}</div>
                        {item.bottleSize > 0 && item.bottleUnit && <div className="text-xs text-slate-400 font-normal">{formatBottleText(item.amount, item.unit, item.bottleSize, item.bottleUnit)}</div>}
                      </td>
                      <td className="p-3 text-slate-500 whitespace-nowrap">{item.unit}</td>
                      <td className="p-3 text-slate-600 whitespace-nowrap">{getManufacturerName(item.manufacturer) || '-'}</td>
                      <td className="p-3 text-xs whitespace-nowrap">
                        <div className="space-y-1">
                          {item.lastAdjustedAt ? (
                            <div>
                              <div className="font-bold text-emerald-700">보정 {formatAdminDateTime(item.lastAdjustedAt)}</div>
                              <div className="text-slate-400">{item.lastAdjustedDelta > 0 ? '+' : ''}{formatQty(item.lastAdjustedDelta || 0)}{item.unit || 'L'} · {item.lastAdjustedReason || '-'}</div>
                            </div>
                          ) : null}
                          {item.lastEditedAt ? (
                            <div>
                              <div className="font-bold text-amber-700">수정 {formatAdminDateTime(item.lastEditedAt)}</div>
                              <div className="text-slate-400">{item.lastEditReason || '-'}</div>
                            </div>
                          ) : null}
                          {!item.lastAdjustedAt && !item.lastEditedAt && <span className="text-slate-300">-</span>}
                        </div>
                      </td>
                      <td className="p-3 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => openShelfMoveModal(item)}
                            className="text-xs px-2 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 transition font-bold flex items-center gap-1"
                            title="다른 선반으로 이동"
                          >
                            <MoveRight size={12}/> 이동
                          </button>
                          <button
                            onClick={() => openInventoryEditModal(item)}
                            className="text-xs px-2 py-1 bg-violet-50 text-violet-700 border border-violet-200 rounded-lg hover:bg-violet-100 transition font-bold flex items-center gap-1"
                            title="재고 정보 수정"
                          >
                            <Edit2 size={12}/> 정보
                          </button>
                          <button
                            onClick={() => setInvEditModal({ ...item })}
                            className="text-xs px-2 py-1 bg-amber-50 text-amber-700 border border-amber-200 rounded-lg hover:bg-amber-100 transition font-bold flex items-center gap-1"
                            title="병/캔 단위 설정"
                          >
                            <PackagePlus size={12}/> 용기
                          </button>
                          <button
                            onClick={() => openInventoryAdjustModal(item)}
                            className="text-xs px-2 py-1 bg-blue-50 text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-100 transition font-bold flex items-center gap-1"
                            title="재고 불일치 빠른 보정"
                          >
                            <RotateCcw size={12}/> 보정
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  };

  const renderStorageStatusScreen = () => {
    const filterStorage = historyFilter.statusStorage || 'All';
    const setFilterStorage = (val) => setHistoryFilter({...historyFilter, statusStorage: val});

    const filteredInventory = inventory.filter(i => Number(i.amount) > 0 && (filterStorage === 'All' || i.storage === filterStorage));
    const totalAmountText = formatUnitTotals(sumByBaseUnit(filteredInventory));
    const totalChemicals = new Set(filteredInventory.map(item => item.chemicalName).filter(Boolean)).size;
    const totalLabs = new Set(filteredInventory.map(item => item.labName).filter(Boolean)).size;
    const labGrouped = [...new Set(filteredInventory.map(i => i.labName).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ko'));

    return (
      <div className="space-y-4 md:space-y-6">
         <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2"><FlaskConical className="text-blue-600" /> 위험물 보관 현황</h2>
         <div className="bg-white p-4 rounded-xl shadow-sm border flex flex-wrap gap-4 items-center">
            <div className="flex items-center gap-2 w-full md:w-auto">
                <Filter size={18} className="text-slate-500"/>
                <select className="border p-2 rounded flex-1 md:flex-none" value={filterStorage} onChange={e => setFilterStorage(e.target.value)}>
                    <option value="All">전체 저장소</option>
                    {publicStatusStorageOptions.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
            </div>
         </div>

         <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
              <div className="text-xs font-bold text-blue-700">총 보관량</div>
              <div className="mt-1 text-2xl font-bold text-blue-700">{totalAmountText}</div>
              <div className="mt-1 text-xs text-blue-500">선택한 저장소 기준 합계</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-bold text-slate-500">물질 종류</div>
              <div className="mt-1 text-2xl font-bold text-slate-800">{totalChemicals}</div>
              <div className="mt-1 text-xs text-slate-400">중복 제외 물질 수</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-bold text-slate-500">실험실 수</div>
              <div className="mt-1 text-2xl font-bold text-slate-800">{totalLabs}</div>
              <div className="mt-1 text-xs text-slate-400">현재 조건에 포함된 실험실</div>
            </div>
         </div>

         <div className="bg-white rounded-xl shadow border overflow-hidden">
            <div className="flex items-center justify-between p-4 bg-slate-50 border-b">
              <h3 className="text-lg font-bold text-slate-700">🧪 실험실별 전체 보기</h3>
              <span className="text-xs text-slate-500">실험실을 누르면 선반/제조사까지 확인할 수 있습니다.</span>
            </div>
            <div className="max-h-[520px] overflow-y-auto p-2">
              {labGrouped.length === 0 ? (
                <div className="p-8 text-center text-slate-400">표시할 재고가 없습니다.</div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {labGrouped.map((lab) => {
                    const labItems = filteredInventory.filter(i => i.labName === lab);
                    const labTotalText = formatUnitTotals(sumByBaseUnit(labItems));
                    return (
                      <li key={lab} className="p-4 hover:bg-slate-50 flex justify-between items-center cursor-pointer gap-3" onClick={() => setSelectedLabDetail({ labName: lab, sortKey: 'shelf', sortDir: 'asc', items: labItems })}>
                        <div className="min-w-0">
                          <div className="font-bold text-slate-700 truncate mr-2">{lab}</div>
                          <div className="text-xs text-slate-400 mt-1">{labItems.length}건 · {labTotalText}</div>
                        </div>
                        <button className="text-xs bg-blue-100 text-blue-700 px-3 py-1 rounded-full font-bold flex-shrink-0">보유 목록</button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
         </div>

         {selectedLabDetail && (
             <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setSelectedLabDetail(null)}>
                 <div className="bg-white p-4 md:p-6 rounded-xl shadow-xl w-full max-w-2xl max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
                     <h3 className="text-lg md:text-xl font-bold text-slate-800 border-b pb-3">{selectedLabDetail.labName} 보유품목</h3>
                     <div className="flex gap-2 mt-2 mb-1 px-1">
                       <button onClick={() => setSelectedLabDetail(prev => ({...prev, sortKey: 'shelf', sortDir: prev.sortKey==='shelf'?(prev.sortDir==='asc'?'desc':'asc'):'asc'}))}
                         className={`text-xs px-2 py-1 rounded border ${selectedLabDetail.sortKey==='shelf'?'bg-blue-50 border-blue-300 text-blue-700 font-bold':'border-slate-200 text-slate-500'}`}>
                         선반 {selectedLabDetail.sortKey==='shelf'?(selectedLabDetail.sortDir==='asc'?'▲':'▼'):'⇅'}
                       </button>
                       <button onClick={() => setSelectedLabDetail(prev => ({...prev, sortKey: 'chemicalName', sortDir: prev.sortKey==='chemicalName'?(prev.sortDir==='asc'?'desc':'asc'):'asc'}))}
                         className={`text-xs px-2 py-1 rounded border ${selectedLabDetail.sortKey==='chemicalName'?'bg-blue-50 border-blue-300 text-blue-700 font-bold':'border-slate-200 text-slate-500'}`}>
                         물질명 {selectedLabDetail.sortKey==='chemicalName'?(selectedLabDetail.sortDir==='asc'?'▲':'▼'):'⇅'}
                       </button>
                     </div>
                     <div className="flex-1 overflow-y-auto mt-1">
                       <table className="w-full text-sm text-left hidden md:table">
                         <thead className="bg-slate-50 sticky top-0 border-b">
                           <tr>
                             <th className="p-2 w-16 whitespace-nowrap text-slate-600">선반</th>
                             <th className="p-2 text-slate-600">물질명 / 제조사</th>
                             <th className="p-2 text-right whitespace-nowrap text-slate-600">수량</th>
                           </tr>
                         </thead>
                         <tbody className="divide-y">
                           {[...selectedLabDetail.items].sort((a,b)=>{
                             const k=selectedLabDetail.sortKey||'shelf', d=selectedLabDetail.sortDir==='desc'?-1:1;
                             return d*(a[k]||'').toString().localeCompare((b[k]||'').toString(),'ko',{numeric:true});
                           }).map((item)=>(
                             <tr key={item.id} className="hover:bg-slate-50">
                               <td className="p-2 font-bold text-blue-600 whitespace-nowrap">{item.shelf}</td>
                               <td className="p-2"><div className="font-bold">{item.chemicalName}</div><div className="text-xs text-slate-500">{getManufacturerName(item.manufacturer)}</div></td>
                               <td className="p-2 text-right font-medium whitespace-nowrap">{formatBottleDisplay(item.amount, item.unit, item.bottleSize, item.bottleUnit, item.bottleCount)}</td>
                             </tr>
                           ))}
                         </tbody>
                       </table>
                       <div className="md:hidden space-y-2 pb-2">
                         {[...selectedLabDetail.items].sort((a,b)=>{
                           const k=selectedLabDetail.sortKey||'shelf', d=selectedLabDetail.sortDir==='desc'?-1:1;
                           return d*(a[k]||'').toString().localeCompare((b[k]||'').toString(),'ko',{numeric:true});
                         }).map((item)=>(
                           <div key={item.id} className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg p-2.5">
                             <div className="flex items-center gap-2 flex-1 min-w-0">
                               <div className="text-sm font-bold text-blue-600 w-12 flex-shrink-0">{item.shelf}</div>
                               <div className="min-w-0">
                                 <div className="font-bold text-slate-700 truncate">{item.chemicalName}</div>
                                 <div className="text-xs text-slate-500 truncate">{getManufacturerName(item.manufacturer)}</div>
                               </div>
                             </div>
                             <div className="text-sm font-bold text-orange-600 flex-shrink-0">{formatBottleDisplay(item.amount, item.unit, item.bottleSize, item.bottleUnit, item.bottleCount)}</div>
                           </div>
                         ))}
                       </div>
                     </div>
                     <button onClick={() => setSelectedLabDetail(null)} className="mt-4 w-full py-3 bg-slate-800 text-white rounded-lg font-bold">닫기</button>
                 </div>
             </div>
         )}
      </div>
    );
  };

  // 승인화면 Firebase 저장 헬퍼
  const saveEditedRequest = async (updated, { approveAfterSave = false } = {}) => {
    const normalizedAmount = roundQty(updated.amount);
    if (!updated.chemicalName?.trim()) {
      showAlert("오류", "물질명을 입력해주세요.");
      return false;
    }
    if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
      showAlert("오류", "수량은 0보다 큰 숫자여야 합니다.");
      return false;
    }

    const normalized = {
      ...updated,
      chemicalName: String(updated.chemicalName || '').trim(),
      manufacturer: String(updated.manufacturer || '').trim(),
      amount: normalizedAmount,
      shelf: updated.shelf || '미지정',
      chemType: normalizeChemicalType(updated.chemType) || getResolvedChemicalType(updated, chemicals),
    };

    const requested = getRequestedAllocations(normalized);
    const invalidLegacyLines = requested.invalidLines || [];
    const invalidRows = requested.invalidRows || [];
    if (invalidRows.length > 0 || invalidLegacyLines.length > 0) {
      const detail = invalidRows.length > 0 ? `행 ${invalidRows.join(', ')}` : invalidLegacyLines.join(', ');
      showAlert("오류", `선반 분할 입력 형식이 올바르지 않습니다.
문제 항목: ${detail}`);
      return false;
    }

    const allocations = requested.allocations || [];
    if (allocations.length > 0) {
      const totalAllocated = allocations.reduce((sum, item) => sum + Number(item.amount), 0);
      if (Math.abs(totalAllocated - normalizedAmount) > 0.000001) {
        showAlert("오류", `선반 분할 합계(${totalAllocated}${normalized.unit || 'L'})가 총 수량(${normalizedAmount}${normalized.unit || 'L'})과 다릅니다.`);
        return false;
      }
      normalized.shelfAllocations = allocations;
      normalized.shelf = allocations.map(item => item.shelf).join(', ');
    } else {
      delete normalized.shelfAllocations;
    }

    delete normalized.shelfAllocationRows;
    delete normalized.shelfAllocationText;

    if (isDemoMode) {
      setRequests(prev => prev.map(r => r.id === normalized.id ? normalized : r));
      setEditingRequest(null);
      invalidateLiveFetchCaches();
      if (approveAfterSave) {
        await approveRequest(normalized);
        return true;
      }
      showAlert("완료", "신청 내역이 수정되었습니다.");
      return true;
    }

    try {
      await updateDoc(docRef('requests', normalized.id), normalized);
      setRequests(prev => prev.map(r => r.id === normalized.id ? normalized : r));
      setEditingRequest(null);
      invalidateLiveFetchCaches();
      if (approveAfterSave) {
        await approveRequest(normalized);
        return true;
      }
      showAlert("완료", "신청 내역이 수정되었습니다.");
      return true;
    } catch {
      showAlert("오류", "수정 저장 실패");
      return false;
    }
  };



  // ── 공지사항 CRUD ──
  const handleSaveNotice = async () => {
    if (isSubmitting) return; // 등록 버튼 연타로 같은 공지가 두 번 저장되는 것 방지
    if (!noticeForm.title.trim() || !noticeForm.content.trim()) {
      showAlert('안내', '제목과 내용을 입력해주세요.');
      return;
    }
    const newNotice = {
      title: noticeForm.title.trim(),
      content: noticeForm.content.trim(),
      important: noticeForm.important,
      createdAt: Date.now(),
      date: getTodayString(),
    };
    if (isDemoMode) {
      setNotices(prev => sortNoticeItems([{ ...newNotice, id: String(Date.now()) }, ...prev]));
    } else {
      setIsSubmitting(true);
      try {
        const noticeDoc = await addDoc(colRef('notices'), newNotice);
        setNotices(prev => sortNoticeItems([{ ...newNotice, id: noticeDoc.id }, ...prev]));
        noticesLoadedRef.current = true;
      } catch { showAlert('오류', '저장 실패'); return; } finally { setIsSubmitting(false); }
    }
    setNoticeForm({ title: '', content: '', important: false });
    showAlert('완료', '공지사항이 등록되었습니다.');
  };

  const handleDeleteNotice = (id) => {
    showConfirm('삭제', '공지사항을 삭제하시겠습니까?', async () => {
      if (isDemoMode) {
        setNotices(prev => prev.filter(n => n.id !== id));
        return;
      }
      try {
        await deleteDoc(docRef('notices', id));
        setNotices(prev => prev.filter(n => n.id !== id));
        noticesLoadedRef.current = true;
      } catch { showAlert('오류', '삭제 실패'); }
    });
  };

  const renderApprovalScreen = () => {
    const pendingReqs = requestStatusSummary.pendingReqs;
    const allReqs = requests;
    const pendingReqRows = pendingReqs.map((req) => ({ req, completeness: getRequestCompleteness(req) }));
    const allReqRows = allReqs.map((req) => ({ req, completeness: getRequestCompleteness(req) }));
    const baseReqRows = approvalViewTab === 'pending' ? pendingReqRows : allReqRows;
    const pendingIncompleteCount = pendingReqRows.filter(({ completeness }) => !completeness.isComplete).length;
    const pendingCompleteCount = pendingReqRows.filter(({ completeness }) => completeness.isComplete).length;
    const displayReqs = baseReqRows
      .filter(({ completeness }) => {
        if (approvalQuickFilter === 'needs_attention') return !completeness.isComplete;
        if (approvalQuickFilter === 'complete') return completeness.isComplete;
        return true;
      })
      .slice()
      .sort((a, b) => {
        if (approvalViewTab === 'pending') {
          const completenessCompare = Number(a.completeness.isComplete) - Number(b.completeness.isComplete);
          if (completenessCompare !== 0) return completenessCompare;
        }
        return String(b.req.actionDate || '').localeCompare(String(a.req.actionDate || '')) || ((b.req.createdAt || 0) - (a.req.createdAt || 0));
      });
    const allocationDraftRows = editingRequest ? getEditableAllocationRows(editingRequest) : [];
    const allocationKeyword = allocationDraftRows.find(row => String(row.shelf || '').trim())?.shelf || (editingRequest?.shelf === '미지정' ? '' : (editingRequest?.shelf || ''));
    const shelfSuggestions = editingRequest
      ? getSuggestedShelves(editingRequest.storage, editingRequest.labName, allocationKeyword)
      : [];
    const editingFilteredChemicals = editingRequest?.chemicalName
      ? chemicals.filter(chem => matchesChemicalKeyword(chem.name, editingRequest.chemicalName)).sort((a,b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'))
      : [...chemicals].sort((a,b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
    const allocationDraftTotal = roundQty(allocationDraftRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
    const allocationDraftRemaining = roundQty((Number(editingRequest?.amount) || 0) - allocationDraftTotal);
    const editingRequestCompleteness = editingRequest ? getRequestCompleteness(editingRequest) : null;

    return (
    <div className="space-y-3">
      <div className="hidden md:flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="hidden md:block text-2xl font-bold text-slate-800">승인 대기 / 관리</h2>
          <p className="hidden md:block text-sm text-slate-500 mt-1">승인 대기는 실시간으로 갱신되고, 전체 내역은 최근 30일만 불러옵니다.</p>
        </div>
        <div className="hidden md:flex gap-2 self-start">
          <button onClick={() => { openLedgerModal(); loadLedgerRows({ date: getTodayString(), storage: STORAGE_NAMES[1] || STORAGE_NAMES[0], includePending: true }); }} className="px-3 py-2 rounded-lg bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 flex items-center gap-2">
            <Printer size={14}/> 대장 인쇄
          </button>
          <button onClick={() => loadRequestsOnce({ force: true, includeRecent: approvalViewTab === 'all' })} className="px-3 py-2 rounded-lg border bg-white text-slate-700 font-bold text-sm hover:bg-slate-50 flex items-center gap-2">
            <RotateCcw size={14}/> {isRequestsLoading ? '불러오는 중...' : '새로고침'}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg bg-slate-100 p-1">
          <button onClick={() => setApprovalViewTab('pending')} className={`px-3 py-1.5 rounded-md font-bold text-sm transition ${approvalViewTab === 'pending' ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>
            대기 중 <span className={`ml-0.5 ${pendingIncompleteCount > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>{pendingReqs.length}</span>
          </button>
          <button onClick={() => setApprovalViewTab('all')} className={`px-3 py-1.5 rounded-md font-bold text-sm transition ${approvalViewTab === 'all' ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>
            전체 내역
          </button>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          <button onClick={() => setApprovalQuickFilter('all')} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${approvalQuickFilter === 'all' ? 'bg-slate-800 text-white border-slate-800' : 'bg-white text-slate-600 border-slate-200'}`}>전체</button>
          <button onClick={() => setApprovalQuickFilter('needs_attention')} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${approvalQuickFilter === 'needs_attention' ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-rose-700 border-rose-200'}`}>보완 필요{approvalViewTab === 'pending' && pendingIncompleteCount > 0 ? ` ${pendingIncompleteCount}` : ''}</button>
          <button onClick={() => setApprovalQuickFilter('complete')} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${approvalQuickFilter === 'complete' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-emerald-700 border-emerald-200'}`}>입력 완료{approvalViewTab === 'pending' && pendingCompleteCount > 0 ? ` ${pendingCompleteCount}` : ''}</button>
        </div>
        <button onClick={() => { openLedgerModal(); loadLedgerRows({ date: getTodayString(), storage: STORAGE_NAMES[1] || STORAGE_NAMES[0], includePending: true }); }} className="md:hidden ml-auto p-2 rounded-lg bg-blue-600 text-white" aria-label="대장 인쇄"><Printer size={14} /></button>
        <button onClick={() => loadRequestsOnce({ force: true, includeRecent: approvalViewTab === 'all' })} className="md:hidden p-2 rounded-lg border bg-white text-slate-600" aria-label="새로고침"><RotateCcw size={14} className={isRequestsLoading ? 'animate-spin' : ''} /></button>
      </div>

      {/* 모바일: 한 건당 짧은 카드 */}
      <div className="md:hidden space-y-2">
        {displayReqs.length === 0 ? (
          <div className="bg-white rounded-xl border p-6 text-center text-slate-500 text-sm">항목이 없습니다.</div>
        ) : displayReqs.map(({ req, completeness }) => {
          const busy = processingRequestIds.has(String(req.id));
          return (
          <div key={req.id} className={`rounded-xl border bg-white px-3 py-2.5 ${completeness.isComplete ? 'border-slate-200' : 'border-rose-300'}`}>
            <div className="flex items-center gap-1.5 text-xs">
              <TypeBadge type={req.type} />
              <span className="font-bold text-slate-700">{formatDateWithWeekday(req.actionDate || req.date)}</span>
              <span className="text-slate-400 truncate">· {req.storage}</span>
              <span className="ml-auto flex-shrink-0"><StatusBadge status={req.status} /></span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-2">
              <span className="font-bold text-slate-800 truncate">{req.chemicalName}</span>
              <span className="font-bold text-blue-700 whitespace-nowrap">{formatBottleDisplay(req.amount, req.unit, req.bottleSize, req.bottleUnit, req.bottleCount)}</span>
            </div>
            <div className="text-xs text-slate-500 truncate">{req.labName} · {getManufacturerName(req.manufacturer) || '제조사 -'} · 선반 {getRequestShelfDisplay(req)}</div>
            {!completeness.isComplete && <div className="text-[11px] font-bold text-rose-600 mt-0.5">{completeness.helperText}</div>}
            {req.inventoryLocked && <div className="text-[11px] font-bold text-amber-700 mt-0.5">재고 유지 편집 모드</div>}
            <div className="flex gap-1.5 mt-2">
              {req.status === 'PENDING' ? <>
                <button disabled={busy} onClick={() => setEditingRequest(toEditableRequest(req))} className="flex-1 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-bold text-xs disabled:opacity-50">수정</button>
                <button disabled={busy} onClick={() => approveRequest(req)} className="flex-[2] py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-xs disabled:opacity-60">{busy ? '처리 중...' : (req.inventoryLocked ? '승인(재고 유지)' : '승인')}</button>
                <button disabled={busy} onClick={() => rejectRequest(req.id)} className="flex-1 py-1.5 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 font-bold text-xs disabled:opacity-50">거절</button>
              </> : <>
                <button onClick={() => recycleRequestToPending(req)} className="flex-1 py-1.5 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 font-bold text-xs">↺ 대기로 이동</button>
                <button onClick={() => handleDeleteRequest(req)} className="flex-1 py-1.5 rounded-lg bg-rose-50 text-rose-600 border border-rose-200 font-bold text-xs">완전 삭제</button>
              </>}
            </div>
          </div>
          );
        })}
      </div>

      {/* PC: 촘촘한 표 (짧은 열은 내용 너비만큼만, 물질 열이 나머지 차지) */}
      <div className="hidden md:block bg-white rounded-xl shadow-sm border overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 border-b text-xs text-slate-500">
            <tr>
              <th className="px-2 py-2 w-px whitespace-nowrap">구분</th>
              <th className="px-2 py-2 w-px whitespace-nowrap">반출입일</th>
              <th className="px-2 py-2 w-px whitespace-nowrap">저장소 / 실험실</th>
              <th className="px-2 py-2">물질 / 수량</th>
              <th className="px-2 py-2 w-px whitespace-nowrap">상태</th>
              <th className="px-2 py-2 w-px whitespace-nowrap text-center">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {displayReqs.length === 0 ? (
                <tr><td colSpan="6" className="p-6 text-center text-slate-500">항목이 없습니다.</td></tr>
            ) : (
                displayReqs.map(({ req, completeness }) => {
                const busy = processingRequestIds.has(String(req.id));
                return (
                <tr key={req.id} className={completeness.isComplete ? 'hover:bg-slate-50' : 'bg-rose-50/50'}>
                    <td className="px-2 py-1.5 whitespace-nowrap"><TypeBadge type={req.type} /></td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs font-bold text-slate-700">{formatDateWithWeekday(req.actionDate || req.date)}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs"><span className="font-bold">{req.storage}</span><div className="text-slate-500">{req.labName}</div></td>
                    <td className="px-2 py-1.5 text-xs">
                      <div><span className="font-bold text-slate-800">{req.chemicalName}</span> <span className="font-bold text-blue-600 whitespace-nowrap">{formatBottleDisplay(req.amount, req.unit, req.bottleSize, req.bottleUnit, req.bottleCount)}</span></div>
                      <div className="text-slate-500">{getManufacturerName(req.manufacturer) || '제조사 -'} · 선반 {getRequestShelfDisplay(req)}</div>
                      {!completeness.isComplete && <div className="text-[11px] font-bold text-rose-600">{completeness.helperText}</div>}
                      {req.inventoryLocked && <div className="text-[11px] text-amber-700 font-bold">재고 유지 편집 모드</div>}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap"><StatusBadge status={req.status} /></td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                        <div className="flex justify-center gap-1">
                        {req.status === 'PENDING' && <>
                          <button disabled={busy} onClick={() => setEditingRequest(toEditableRequest(req))} className="p-1.5 bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition disabled:opacity-50" title="내용 수정"><Edit2 size={15}/></button>
                          <button disabled={busy} onClick={() => approveRequest(req)} className="p-1.5 bg-green-500 text-white rounded hover:bg-green-600 transition disabled:opacity-60" title={busy ? '처리 중...' : (req.inventoryLocked ? '승인(재고 유지)' : '승인')}>{busy ? <RotateCcw size={15} className="animate-spin"/> : <CheckCircle size={15}/>}</button>
                          <button disabled={busy} onClick={() => rejectRequest(req.id)} className="p-1.5 bg-red-500 text-white rounded hover:bg-red-600 transition disabled:opacity-50" title="거절"><XCircle size={15}/></button>
                          <button disabled={busy} onClick={() => handleDeleteRequest(req)} className="p-1.5 bg-slate-100 text-slate-500 rounded hover:bg-red-100 hover:text-red-600 transition disabled:opacity-50" title="삭제"><Trash2 size={15}/></button>
                        </>}
                        {req.status !== 'PENDING' && <>
                            <button onClick={() => recycleRequestToPending(req)} className="p-1.5 bg-amber-50 text-amber-700 rounded hover:bg-amber-100 transition border border-amber-200" title="승인 대기로 이동(재고 유지)"><RotateCcw size={15}/></button>
                            <button onClick={() => handleDeleteRequest(req)} className="p-1.5 bg-red-50 text-red-500 rounded hover:bg-red-100 transition border border-red-200" title="완전 삭제(재고 롤백)"><Trash2 size={15}/></button>
                        </>}
                        </div>
                    </td>
                </tr>
                );
                })
            )}
          </tbody>
        </table>
      </div>

      {editingRequest && (
        <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-3 md:p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-5 pt-5 md:px-6 md:pt-6">
              <h3 className="text-xl font-bold mb-4 text-slate-800 flex items-center gap-2"><Edit2 size={20} className="text-blue-600"/> 신청 내역 수정</h3>
              {editingRequestCompleteness && (
                <div className={`mb-4 rounded-xl border px-3 py-2 text-xs ${editingRequestCompleteness.badgeClass} ${editingRequestCompleteness.helperClass}`}>
                  <div className="font-bold">{editingRequestCompleteness.isComplete ? '입력 완료 상태입니다. 저장 후 바로 승인해도 됩니다.' : '미지정 항목이 있어 확인이 필요합니다.'}</div>
                  <div className="mt-1">{editingRequestCompleteness.isComplete ? editingRequestCompleteness.helperText : `미기입 항목: ${editingRequestCompleteness.missingFields.join(', ')}`}</div>
                </div>
              )}
            </div>
            <div className="flex-1 overflow-y-auto px-5 md:px-6 pb-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">신청 유형</label>
                  <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.type} onChange={e=>setEditingRequest({...editingRequest, type: e.target.value})}>
                    <option value="IN">반입 (입고)</option>
                    <option value="OUT">반출 (출고)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">반출입 예정일</label>
                  <input type="date" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.actionDate || editingRequest.date || getTodayString()} onChange={e=>setEditingRequest({...editingRequest, actionDate: e.target.value})}/>
                </div>
              </div>
              <div className="relative">
                <label className="text-xs font-bold text-slate-600 mb-1 block">물질명</label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500"
                      value={editingRequest.chemicalName}
                      onChange={e => { setEditingRequest({...editingRequest, chemicalName: e.target.value}); setIsEditChemDropdownOpen(true); }}
                      onFocus={() => setIsEditChemDropdownOpen(true)}
                      onBlur={() => setTimeout(() => setIsEditChemDropdownOpen(false), 200)}
                      placeholder="예: a, acetone, 아세톤"
                    />
                    {isEditChemDropdownOpen && (
                      <div className="absolute top-full left-0 right-0 bg-white border rounded-lg shadow-xl mt-1 max-h-64 overflow-y-auto z-20">
                        {editingFilteredChemicals.length > 0 ? editingFilteredChemicals.slice(0, 12).map((chem) => (
                          <button
                            key={chem.id || chem.name}
                            type="button"
                            className="w-full text-left p-3 hover:bg-blue-50 text-sm border-b last:border-b-0 flex justify-between items-center"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setEditingRequest({
                                ...editingRequest,
                                chemicalName: getPreferredChemicalLabel(chem.name),
                                chemType: chem.type,
                                cas: chem.cas,
                              });
                              setIsEditChemDropdownOpen(false);
                            }}
                          >
                            <span className="font-bold text-slate-700">{getPreferredChemicalLabel(chem.name)}</span>
                            <span className="text-xs text-slate-400 bg-slate-100 px-2 py-0.5 rounded">{chem.type}</span>
                          </button>
                        )) : (
                          <div className="p-3 text-slate-400 text-sm text-center">검색 결과가 없습니다. 직접 입력하세요.</div>
                        )}
                      </div>
                    )}
                  </div>
                  <button type="button" className="bg-slate-800 text-white px-3 rounded-lg hover:bg-slate-900 flex items-center gap-1" onClick={() => setIsEditChemDropdownOpen(!isEditChemDropdownOpen)} title="물질 목록 열기"><Search size={16}/></button>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">한글/영문 일부만 입력해도 등록된 물질명이 드롭다운으로 추천됩니다.</p>
              </div>
              <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">수량</label>
                  <input type="number" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.amount} onChange={e=>setEditingRequest({...editingRequest, amount: e.target.value})}/>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">단위</label>
                  <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.unit} onChange={e=>setEditingRequest({...editingRequest, unit: e.target.value})}>
                    {QTY_UNITS.map(u => <option key={u}>{u}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">성상(물질 유형)</label>
                  <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.chemType || ''} onChange={e=>setEditingRequest({...editingRequest, chemType: e.target.value})}>
                    {CHEM_TYPE_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-600 mb-1 block">제조사</label>
                  <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={editingRequest.manufacturer} onChange={e=>setEditingRequest({...editingRequest, manufacturer: e.target.value})}>
                    <option value="">선택</option>
                    {[...manufacturers].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko')).map((m) => <option key={m.id || m.name} value={m.name}>{m.name}</option>)}
                  </select>
                </div>
              </div>
              {(editingRequest.type === 'IN' || editingRequest.type === 'OUT') && (
                <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-bold text-slate-700">선반별 {editingRequest.type === 'IN' ? '보관' : '출고'} 배치</label>
                    <button
                      type="button"
                      onClick={() => setEditingRequest({
                        ...editingRequest,
                        shelfAllocationRows: [...allocationDraftRows, { shelf: '', amount: '' }]
                      })}
                      className="px-2.5 py-1 rounded-lg border border-blue-200 bg-white text-blue-700 text-xs font-bold hover:bg-blue-50"
                    >
                      + 선반 추가
                    </button>
                  </div>

                  <div className="space-y-2">
                    {allocationDraftRows.map((row, index) => (
                      <div key={index} className="grid grid-cols-[1fr_110px_auto] gap-2 items-center">
                        <input
                          type="text"
                          className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500"
                          value={row.shelf}
                          onChange={e => setEditingRequest({
                            ...editingRequest,
                            shelfAllocationRows: allocationDraftRows.map((item, rowIndex) => rowIndex === index ? { ...item, shelf: e.target.value } : item)
                          })}
                          placeholder="선반 예: A-1"
                        />
                        <input
                          type="number"
                          className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500"
                          value={row.amount}
                          onChange={e => setEditingRequest({
                            ...editingRequest,
                            shelfAllocationRows: allocationDraftRows.map((item, rowIndex) => rowIndex === index ? { ...item, amount: e.target.value } : item)
                          })}
                          placeholder="수량"
                        />
                        <button
                          type="button"
                          onClick={() => setEditingRequest({
                            ...editingRequest,
                            shelfAllocationRows: allocationDraftRows.length === 1 ? [{ shelf: '', amount: '' }] : allocationDraftRows.filter((_, rowIndex) => rowIndex !== index)
                          })}
                          className="px-2 py-2 rounded-lg border border-rose-200 bg-white text-rose-600 text-xs font-bold hover:bg-rose-50"
                        >
                          삭제
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {shelfSuggestions.length > 0 ? shelfSuggestions.slice(0, 8).map((shelf) => {
                      const selectedSingleShelf = allocationDraftRows.length === 1 ? String(allocationDraftRows[0]?.shelf || '').trim() : '';
                      const isSelected = selectedSingleShelf === shelf;
                      return (
                        <button
                          key={shelf}
                          type="button"
                          onClick={() => setEditingRequest({
                            ...editingRequest,
                            shelfAllocationRows: [{
                              shelf,
                              amount: editingRequest.amount || allocationDraftRows.find(item => Number(item.amount) > 0)?.amount || ''
                            }]
                          })}
                          className={`px-2 py-1 rounded-full border text-xs font-bold transition ${isSelected ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-blue-200 text-blue-700 hover:bg-blue-100'}`}
                        >
                          {shelf}
                        </button>
                      );
                    }) : <span className="text-[11px] text-slate-400">선반 제안이 없으면 직접 입력하거나 + 선반 추가로 행을 더해 주세요.</span>}
                  </div>

                  <div className="flex flex-wrap gap-3 text-[11px] font-medium">
                    <span className="text-slate-600">배치 합계: {formatQty(allocationDraftTotal)}{editingRequest.unit || 'L'}</span>
                    <span className={allocationDraftRemaining === 0 ? 'text-emerald-700' : 'text-amber-700'}>
                      남은 수량: {formatQty(allocationDraftRemaining)}{editingRequest.unit || 'L'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">퀵 버튼은 단일 선반 선택용입니다. 다른 선반을 추가하려면 + 선반 추가를 눌러 직접 입력하세요.</p>
                </div>
              )}
            </div>
            <div className="sticky bottom-0 bg-white border-t px-5 py-4 md:px-6 flex flex-col sm:flex-row gap-3 justify-end pb-[calc(env(safe-area-inset-bottom)+1rem)]">
              <button onClick={() => { setIsEditChemDropdownOpen(false); setEditingRequest(null); }} className="w-full sm:w-auto px-4 py-2 bg-slate-200 rounded-lg font-medium hover:bg-slate-300">취소</button>
              <button disabled={processingRequestIds.has(String(editingRequest.id))} onClick={() => { setIsEditChemDropdownOpen(false); saveEditedRequest(editingRequest); }} className="w-full sm:w-auto px-5 py-2 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed">저장</button>
              {editingRequest.status === 'PENDING' && (
                <button disabled={processingRequestIds.has(String(editingRequest.id))} onClick={() => { setIsEditChemDropdownOpen(false); saveEditedRequest(editingRequest, { approveAfterSave: true }); }} className="w-full sm:w-auto px-5 py-2 bg-emerald-600 text-white rounded-lg font-bold hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed">{processingRequestIds.has(String(editingRequest.id)) ? '처리 중...' : '저장 후 승인'}</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );};

  // 연구원: 이 기기에서 넣은 '대기 중' 신청을 직접 취소 (승인·반려된 신청은 취소 불가)
  const canCancelMyRequest = (req) => req.status === 'PENDING' && !!req.createdBy && req.createdBy === user?.uid;
  const handleCancelMyRequest = (req) => {
    showConfirm('신청 취소', `${formatDateWithWeekday(req.actionDate || req.date)} ${req.type === 'OUT' ? '반출' : '반입'} · ${req.chemicalName} ${formatQty(req.amount)}${req.unit || 'L'}\n\n이 신청을 취소할까요? 취소한 신청은 되돌릴 수 없습니다.`, async () => {
      try {
        if (!isDemoMode) {
          await deleteDoc(docRef('requests', req.id));
          requestFetchMetaRef.current = { scope: '', fetchedAt: 0 };
        }
        setRequests(prev => prev.filter(item => item.id !== req.id));
        setRecentSubmissions(prev => prev.filter(item => !(item.chemicalName === req.chemicalName && item.actionDate === req.actionDate && item.storage === req.storage)));
        showAlert('완료', '신청을 취소했습니다.');
      } catch (error) {
        console.error(error);
        showAlert('오류', error?.code === 'permission-denied' ? '이미 처리되었거나 다른 기기에서 넣은 신청이라 취소할 수 없습니다.' : '취소하지 못했습니다. 잠시 후 다시 시도해주세요.');
      }
    });
  };

  const renderMyRequestsScreen = () => {
    // ✅ 이 기기에 기억된 실험실의 신청만 표시 (다른 실험실 신청은 보이지 않게)
    const viewLab = myLab;
    const myRequests = viewLab
      ? requests.filter(req => req.storage === viewLab.storage && req.labName === viewLab.labName)
      : [];
    const labsForStorage = viewLab ? labs.filter(l => l.storage === viewLab.storage).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko')) : [];
    const pendingMine = myRequests.filter(req => req.status === 'PENDING').length;
    const today = getTodayString();
    // 오늘 이후 예정이고 반려되지 않은 신청 → 캘린더 추가 버튼 표시
    const calendarEventFor = (req) => {
      if (req.status === 'REJECTED' || String(req.actionDate || '') < today) return null;
      return groupCalendarEvents([{ ...req, amountText: `${formatQty(req.amount)}${req.unit || 'L'}` }])[0] || null;
    };
    const CalendarButton = ({ req, compact }) => {
      const ev = calendarEventFor(req);
      if (!ev) return null;
      return (
        <button type="button" onClick={() => downloadIcsFile([ev])} title={`${formatDateWithWeekday(ev.date)} ${ev.hours.start}~${ev.hours.end} 캘린더에 추가`}
          className={`inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-bold hover:bg-indigo-100 ${compact ? 'px-2 py-1 text-[11px]' : 'px-3 py-2 text-xs w-full justify-center'}`}>
          📅 {compact ? '캘린더' : `캘린더에 추가 (${ev.hours.start}~${ev.hours.end})`}
        </button>
      );
    };

    return (
    <>
      <div className="space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2"><History className="text-blue-600"/> 신청 현황</h2>
            <p className="text-sm text-slate-500 mt-1">선택한 실험실의 최근 30일 신청과 승인 대기 신청이 보입니다. 상태가 바뀌지 않았다면 새로고침을 눌러 주세요.</p>
          </div>
          <button onClick={() => loadRequestsOnce({ force: true })} className="self-start px-3 py-2 rounded-lg border bg-white text-slate-700 font-bold text-sm hover:bg-slate-50 flex items-center gap-2">
            <RotateCcw size={14}/> {isRequestsLoading ? '불러오는 중...' : '새로고침'}
          </button>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col md:flex-row md:items-end gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold text-slate-500">저장소</span>
              <select className="border border-slate-300 p-2.5 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none"
                value={viewLab?.storage || ''}
                onChange={e => { const storage = e.target.value; const first = labs.filter(l => l.storage === storage).sort((x, y) => String(x.name).localeCompare(String(y.name), 'ko'))[0]; saveMyLab(storage, first ? first.name : null); }}>
                <option value="">저장소 선택</option>
                {STORAGE_NAMES.map(st => <option key={st} value={st}>{st}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-bold text-slate-500">실험실</span>
              <select className="border border-slate-300 p-2.5 rounded-xl bg-white focus:ring-2 focus:ring-blue-500 focus:outline-none disabled:bg-slate-100"
                value={viewLab?.labName || ''} disabled={!viewLab}
                onChange={e => saveMyLab(viewLab.storage, e.target.value)}>
                {labsForStorage.map(l => <option key={l.id} value={l.name}>{l.name}</option>)}
              </select>
            </label>
          </div>
          {viewLab && (
            <div className="text-xs text-slate-500 md:pb-3 md:whitespace-nowrap">
              {myRequests.length}건{pendingMine > 0 && <> · <span className="font-bold text-amber-600">대기 {pendingMine}건</span></>} · <span className="text-emerald-600 font-bold">이 기기에 기억됨</span>
            </div>
          )}
        </div>

        {renderCalendarBanner()}

        {!viewLab && (
          <div className="bg-white rounded-xl border p-8 text-center text-slate-500">
            위에서 저장소와 실험실을 선택하면 해당 실험실의 신청 내역만 보입니다.
            <div className="text-xs text-slate-400 mt-1">한 번 선택하면 이 기기에 기억되어 다음부터 자동으로 표시됩니다.</div>
          </div>
        )}

        <div className={viewLab ? "md:hidden space-y-3" : "hidden"}>
          {myRequests.map(req => (
            <div key={req.id} className="bg-white rounded-xl border shadow-sm p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-bold text-slate-800">{req.chemicalName}</div>
                  <div className="text-xs text-slate-500 mt-1">{req.storage} · {req.labName}</div>
                </div>
                <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${req.type === 'IN' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>{req.type === 'IN' ? '반입' : '반출'}</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">신청일</div><div className="text-slate-700">{req.actionDate || req.date || '-'}</div></div>
                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">상태</div><div><StatusBadge status={req.status} /></div></div>
                <div className="col-span-2"><CalendarButton req={req} /></div>
                {canCancelMyRequest(req) && <div className="col-span-2"><button type="button" onClick={() => handleCancelMyRequest(req)} className="w-full px-3 py-2 rounded-lg border border-rose-200 bg-white text-rose-600 text-xs font-bold hover:bg-rose-50">신청 취소</button></div>}
                <div className="rounded-lg bg-slate-50 p-2 col-span-2"><div className="text-[11px] text-slate-400">수량 / 제조사</div><div className="font-medium text-slate-700">{formatBottleDisplay(req.amount, req.unit, req.bottleSize, req.bottleUnit, req.bottleCount)} · {req.manufacturer || '-'}</div></div>
              </div>
            </div>
          ))}
          {viewLab && myRequests.length === 0 && <div className="bg-white rounded-xl border p-8 text-center text-slate-500">신청 내역이 없습니다.</div>}
        </div>

        <div className={viewLab ? "hidden md:block bg-white rounded-xl shadow border overflow-x-auto" : "hidden"}>
          <table className="w-full text-left text-sm whitespace-nowrap min-w-[520px]">
            <thead className="bg-slate-50 border-b">
              <tr>
                  <th className="p-2 md:p-3">신청일</th>
                  <th className="p-2 md:p-3">구분</th>
                  <th className="p-2 md:p-3">저장소 / 실험실</th>
                  <th className="p-2 md:p-3">물질/수량</th>
                  <th className="p-2 md:p-3 text-center">상태</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {myRequests.map(req => (
                <tr key={req.id} className="hover:bg-slate-50 transition">
                  <td className="p-2 md:p-3 text-xs text-slate-600">{req.actionDate || req.date}</td>
                  <td className="p-2 md:p-3"><span className={`px-1.5 py-0.5 rounded text-xs font-bold ${req.type === 'IN' ? 'bg-green-600 text-white' : 'bg-red-600 text-white'}`}>{req.type === 'IN' ? '반입' : '반출'}</span></td>
                  <td className="p-2 md:p-3">
                      <div className="font-bold text-xs text-slate-700">{req.storage}</div>
                      <div className="text-xs text-slate-500">{req.labName}</div>
                  </td>
                  <td className="p-2 md:p-3">
                      <div className="font-bold text-xs text-slate-800">{req.chemicalName} <span className="text-blue-600 text-xs bg-blue-50 px-1 py-0.5 rounded border border-blue-100">{formatBottleDisplay(req.amount, req.unit, req.bottleSize, req.bottleUnit, req.bottleCount)}</span></div>
                      <div className="text-xs text-slate-500">{req.manufacturer}</div>
                  </td>
                  <td className="p-2 md:p-3 text-center">
                      <div className="flex flex-col items-center gap-1"><StatusBadge status={req.status} /><CalendarButton req={req} compact />{canCancelMyRequest(req) && <button type="button" onClick={() => handleCancelMyRequest(req)} className="px-2 py-1 rounded-lg border border-rose-200 text-rose-600 text-[11px] font-bold hover:bg-rose-50">취소</button>}</div>
                  </td>
                </tr>
              ))}
              {viewLab && myRequests.length === 0 && <tr><td colSpan="5" className="p-8 text-center text-slate-500">신청 내역이 없습니다.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
    );
  };

  const renderHistoryScreen = () => {
    const filteredHistory = expandedHistoryEntries.filter(h => {
        if (historyFilter.type !== 'All' && h.type !== historyFilter.type) return false;
        if (historyFilter.storage !== 'All' && h.storage !== historyFilter.storage) return false;
        if (historyFilter.startDate && h.actionDate < historyFilter.startDate) return false;
        if (historyFilter.endDate && h.actionDate > historyFilter.endDate) return false;
        return true;
    });

    const totalInText = formatUnitTotals(sumByBaseUnit(filteredHistory.filter(h => h.type === 'IN')));
    const totalOutText = formatUnitTotals(sumByBaseUnit(filteredHistory.filter(h => h.type === 'OUT')));
    const moveAdjustCount = filteredHistory.filter(h => h.type === 'MOVE' || h.type === 'ADJUST').length;
    const historyMayBeTruncated = history.length >= HISTORY_DEFAULT_LIMIT;
    const historyAmountText = (h) => `${h.type === 'ADJUST' && Number(h.amount) > 0 ? '+' : ''}${formatQty(h.amount)}${h.unit || 'L'}`;

    return (
        <>
        <div className="space-y-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2"><ArrowRightLeft className="text-blue-600"/> 반출입 기록 조회</h2>
                <button onClick={() => loadHistoryOnce({ force: true })} className="self-start px-3 py-2 rounded-lg border bg-white text-slate-700 font-bold text-sm hover:bg-slate-50 flex items-center gap-2">
                    <RotateCcw size={14}/> {isHistoryLoading ? '불러오는 중...' : '새로고침'}
                </button>
            </div>

            <div className="md:hidden rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
                <b>{filteredHistory.length}건</b> · <span className="text-emerald-700">반입 {totalInText}</span> · <span className="text-rose-700">반출 {totalOutText}</span>
            </div>
            <div className="hidden md:grid grid-cols-2 xl:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="text-xs font-bold text-slate-500">조회 건수</div>
                    <div className="mt-1 text-2xl font-bold text-slate-800">{filteredHistory.length}</div>
                    <div className="mt-1 text-xs text-slate-400">현재 필터 기준 표시 행 수</div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                    <div className="text-xs font-bold text-emerald-700">반입 합계</div>
                    <div className="mt-1 text-2xl font-bold text-emerald-700">{totalInText}</div>
                    <div className="mt-1 text-xs text-emerald-600">mL·g는 L·kg로 환산해 합산</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                    <div className="text-xs font-bold text-rose-700">반출 합계</div>
                    <div className="mt-1 text-2xl font-bold text-rose-700">{totalOutText}</div>
                    <div className="mt-1 text-xs text-rose-600">mL·g는 L·kg로 환산해 합산</div>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50 p-4">
                    <div className="text-xs font-bold text-blue-700">선반 이동 · 재고 보정</div>
                    <div className="mt-1 text-2xl font-bold text-blue-700">{moveAdjustCount}</div>
                    <div className="mt-1 text-xs text-blue-600">점검 보고 시 근거 자료로 활용</div>
                </div>
            </div>

            {historyMayBeTruncated && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                    조회 기간의 기록이 많아 <b>최근 {HISTORY_DEFAULT_LIMIT}건까지만</b> 불러왔습니다. 보고서용 CSV는 기간을 한 달 단위로 좁혀서 내려받아 주세요.
                </div>
            )}

            <div className="bg-white p-4 rounded-xl shadow-sm border flex flex-wrap gap-3 items-center">
                <div className="flex items-center gap-2 border p-2 rounded bg-slate-50">
                    <span className="text-sm font-bold text-slate-600 hidden sm:inline">기간:</span>
                    <input 
                        type="date" 
                        className="bg-transparent focus:outline-none text-slate-600 text-sm w-28"
                        value={historyFilter.startDate} 
                        onChange={e => setHistoryFilter({...historyFilter, startDate: e.target.value})}
                        title="시작일"
                    />
                    <span className="text-slate-400">~</span>
                    <input 
                        type="date" 
                        className="bg-transparent focus:outline-none text-slate-600 text-sm w-28"
                        value={historyFilter.endDate} 
                        onChange={e => setHistoryFilter({...historyFilter, endDate: e.target.value})}
                        title="종료일"
                    />
                    {(historyFilter.startDate || historyFilter.endDate) && (
                        <button 
                            onClick={() => setHistoryFilter({...historyFilter, startDate: getDateDaysAgoString(HISTORY_DEFAULT_LOOKBACK_DAYS), endDate: ''})} 
                            className="ml-1 text-slate-400 hover:text-red-500 transition"
                            title="최근 90일 기본값으로 복원"
                        >
                            <X size={16} />
                        </button>
                    )}
                </div>

                <select className="border p-2 rounded focus:ring-2 focus:ring-blue-500" value={historyFilter.type} onChange={e => setHistoryFilter({...historyFilter, type: e.target.value})}>
                    <option value="All">전체 구분</option><option value="IN">반입</option><option value="OUT">반출</option><option value="MOVE">선반 이동</option><option value="ADJUST">재고 보정</option>
                </select>
                <select className="border p-2 rounded focus:ring-2 focus:ring-blue-500" value={historyFilter.storage} onChange={e => setHistoryFilter({...historyFilter, storage: e.target.value})}>
                    <option value="All">전체 저장소</option>
                    {historyStorageOptions.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <div className="ml-auto w-full md:w-auto">
                    <div className="flex gap-2 flex-wrap w-full md:w-auto">
                    <button onClick={() => {
                        const csvHeader = "일자,구분,저장소,선반,실험실,물질명,CAS No.,성상,수량,제조사\n";
                        const csvData = filteredHistory.map(h => {
                            const chemInfo = chemicalInfoMap.get(String(h.chemicalName || '')) || {};
                            const casNo = h.cas && h.cas !== '-' ? h.cas : (chemInfo.cas || '-');
                            const chemType = normalizeChemicalType(h.chemType || chemInfo.type || '-') || '-';
                            const shelfInfo = h.shelf || '미지정';
                            return [
                                csvEscapeText(h.actionDate),
                                csvEscapeText(getHistoryTypeMeta(h.type).label),
                                csvEscapeText(h.storage),
                                csvEscapeText(shelfInfo),
                                csvEscapeText(h.labName),
                                csvEscapeText(h.chemicalName),
                                csvEscapeExcelText(casNo),
                                csvEscapeText(chemType),
                                csvEscapeNumber(h.amount),
                                csvEscapeText(getManufacturerName(h.manufacturer) || '-')
                            ].join(',');
                        }).join("\n");
                        downloadCSV(csvHeader + csvData, `history_${historyFilter.startDate || 'all'}_${historyFilter.endDate || 'all'}.csv`);
                    }} className="flex-1 md:flex-none px-4 py-2 bg-green-600 text-white rounded font-bold flex items-center justify-center gap-2 hover:bg-green-700">
                        <Download size={16}/> CSV 다운로드
                    </button>
                    <button onClick={() => {
                        const rows = filteredHistory.map(h => {
                            const chemInfo = chemicalInfoMap.get(String(h.chemicalName || '')) || {};
                            const casNo = h.cas && h.cas !== '-' ? h.cas : (chemInfo.cas || '-');
                            const chemType = normalizeChemicalType(h.chemType || chemInfo.type || '-') || '-';
                            const shelfInfo = h.shelf || '미지정';
                            const esc = v => String(v||'-').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
                            return `<tr>
                                <td>${esc(h.actionDate)}</td>
                                <td>${esc(getHistoryTypeMeta(h.type).label)}</td>
                                <td>${esc(h.storage)}</td>
                                <td>${esc(shelfInfo)}</td>
                                <td>${esc(h.labName)}</td>
                                <td>${esc(h.chemicalName)}</td>
                                <td>${esc(casNo)}</td>
                                <td>${esc(chemType)}</td>
                                <td>${esc(formatQty(h.amount))}</td>
                                <td>${esc(h.unit)}</td>
                                <td>${esc(getManufacturerName(h.manufacturer)||'-')}</td>
                                <td>${esc(h.reason||'-')}</td>
                            </tr>`;
                        }).join('');
                        const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
<style>table{border-collapse:collapse;font-family:sans-serif;font-size:12px;}
th,td{border:1px solid #ccc;padding:6px 10px;white-space:nowrap;}
th{background:#f1f5f9;font-weight:bold;}</style></head><body>
<h2 style="font-family:sans-serif">반출입 기록 조회</h2>
<table><thead><tr>
<th>처리일자</th><th>구분</th><th>저장소</th><th>선반</th>
<th>실험실</th><th>물질명</th><th>CAS No.</th><th>성상</th>
<th>수량</th><th>단위</th><th>제조사</th><th>사유</th>
</tr></thead><tbody>${rows}</tbody></table></body></html>`;
                        const blob = new Blob([html], {type:'text/html;charset=utf-8'});
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url; a.download = `history_${historyFilter.startDate || 'all'}_${historyFilter.endDate || 'all'}_상세내역.html`;
                        document.body.appendChild(a); a.click();
                        document.body.removeChild(a); URL.revokeObjectURL(url);
                    }} className="flex-1 md:flex-none px-4 py-2 bg-blue-600 text-white rounded font-bold flex items-center justify-center gap-2 hover:bg-blue-700">
                        <Download size={16}/> 상세 HTML 다운로드
                    </button>
                    </div>
                </div>
            </div>

            <div className="md:hidden space-y-3">
                {filteredHistory.map(h => {
                    const chemInfo = chemicals.find(c => c.name === h.chemicalName) || {};
                    const casNo = h.cas && h.cas !== '-' ? h.cas : (chemInfo.cas || '-');
                    const chemType = normalizeChemicalType(h.chemType || chemInfo.type || '-') || '-';
                    const shelfInfo = h.shelf || '미지정';
                    return (
                        <div key={h.id} className="bg-white rounded-xl border shadow-sm p-4 space-y-3">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <div className="font-bold text-slate-800 flex items-center gap-2 flex-wrap">
                                        <span>{h.chemicalName}</span>
                                        {(h.splitHistoryCount || 1) > 1 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-100">분할 {h.splitHistoryIndex}/{h.splitHistoryCount}</span>}
                                    </div>
                                    <div className="text-xs text-slate-500 mt-1">{h.storage} · {h.labName}</div>
                                </div>
                                <TypeBadge type={h.type} />
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-sm">
                                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">처리일자</div><div className="text-slate-700">{h.actionDate}</div></div>
                                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">선반</div><div className="font-bold text-blue-700">{shelfInfo}</div></div>
                                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">CAS / 성상</div><div className="text-xs text-slate-600">{casNo}<br />{chemType}</div></div>
                                <div className="rounded-lg bg-slate-50 p-2"><div className="text-[11px] text-slate-400">수량</div><div className="font-bold text-blue-700">{historyAmountText(h)}</div></div>
                                <div className="rounded-lg bg-slate-50 p-2 col-span-2"><div className="text-[11px] text-slate-400">제조사{h.reason ? ' / 사유' : ''}</div><div className="text-slate-600">{getManufacturerName(h.manufacturer) || '-'}{h.reason ? ` · ${h.reason}` : ''}</div></div>
                            </div>
                        </div>
                    );
                })}
                {filteredHistory.length === 0 && <div className="bg-white rounded-xl border p-8 text-center text-slate-500">기록이 없습니다.</div>}
            </div>

            <div className="hidden md:block bg-white rounded-xl shadow border overflow-x-auto">
                <table className="w-full text-left text-sm whitespace-nowrap min-w-[1100px]">
                    <thead className="bg-slate-50 border-b">
                        <tr>
                            <th className="p-3">처리일자</th>
                            <th className="p-3">구분</th>
                            <th className="p-3">저장소</th>
                            <th className="p-3">실험실</th>
                            <th className="p-3">선반</th>
                            <th className="p-3">물질명 / 세부정보</th>
                            <th className="p-3 text-right">수량</th>
                            <th className="p-3">제조사</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y">
                        {filteredHistory.map(h => {
                            const chemInfo = chemicals.find(c => c.name === h.chemicalName) || {};
                            const casNo = h.cas && h.cas !== '-' ? h.cas : (chemInfo.cas || '-');
                            const chemType = normalizeChemicalType(h.chemType || chemInfo.type || '-') || '-';
                            const shelfInfo = h.shelf || '미지정';

                            return (
                                <tr key={h.id} className="hover:bg-slate-50">
                                    <td className="p-3 text-slate-600">{h.actionDate}</td>
                                    <td className="p-3"><TypeBadge type={h.type} /></td>
                                    <td className="p-3 font-medium text-slate-800">{h.storage}</td>
                                    <td className="p-3 text-slate-600">{h.labName}</td>
                                    <td className="p-3">
                                        <div className="font-bold text-blue-700">{shelfInfo}</div>
                                        {(h.splitHistoryCount || 1) > 1 && <div className="mt-1 text-[11px] text-blue-600">분할 {h.splitHistoryIndex}/{h.splitHistoryCount}</div>}
                                    </td>
                                    <td className="p-3">
                                        <div className="font-medium text-slate-800">{h.chemicalName}</div>
                                        <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                                            <span className="bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">CAS: {casNo}</span>
                                            <span className="bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">{chemType}</span>
                                        </div>
                                        {h.reason && <div className="mt-1 text-xs text-amber-700">사유: {h.reason}</div>}
                                    </td>
                                    <td className="p-3 text-right font-bold text-blue-600">{historyAmountText(h)}</td>
                                    <td className="p-3 text-slate-500">{getManufacturerName(h.manufacturer)}</td>
                                </tr>
                            );
                        })}
                        {filteredHistory.length === 0 && <tr><td colSpan="8" className="p-8 text-center text-slate-500">기록이 없습니다.</td></tr>}
                    </tbody>
                </table>
            </div>
        </div>

        </>
    );
  };

  // ──────────────────────────────────────────────────────────
  // 월간 점검 + 기간별 보고 (관리자)
  //  - 점검: 선반 순서대로 [일치] 또는 실제 수량 입력 → 차이 나는 것만 한 번에 보정(기록에 '재고 보정'으로 남음)
  //    진행 상황은 이 기기에 저장되어 화면을 나갔다 와도 이어서 점검 가능
  //  - 보고: 기간을 고르면 저장소별 입고량·출고량·보관량·이용건수 표를 만들어 복사/CSV 저장
  // ──────────────────────────────────────────────────────────
  const inspectionMonth = getTodayString().slice(0, 7);
  const inspectionStorageKey = `hazmat_inspection_${inspectionStorage}_${inspectionMonth}`;

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(inspectionStorageKey) || '{}');
      setInspectionMarks(saved && typeof saved === 'object' ? saved : {});
    } catch { setInspectionMarks({}); }
  }, [inspectionStorageKey]);

  const updateInspectionMark = (id, mark) => {
    setInspectionMarks(prev => {
      const next = { ...prev };
      if (mark === null) delete next[id]; else next[id] = mark;
      try { window.localStorage.setItem(inspectionStorageKey, JSON.stringify(next)); } catch { /* 저장 실패 무시 */ }
      return next;
    });
  };

  const getInspectionItems = () => inventory
    .filter(item => item.storage === inspectionStorage && Number(item.amount) > 0)
    .sort((a, b) => String(a.shelf || '').localeCompare(String(b.shelf || ''), 'ko', { numeric: true })
      || String(a.labName || '').localeCompare(String(b.labName || ''), 'ko')
      || String(a.chemicalName || '').localeCompare(String(b.chemicalName || ''), 'ko'));

  // 각 품목의 점검 결과: ok(일치) / diff(불일치, actual 있음) / null(미확인)
  const getInspectionResult = (item) => {
    const mark = inspectionMarks[item.id];
    if (!mark) return { status: null };
    if (mark.status === 'ok') return { status: 'ok', actual: roundQty(item.amount) };
    const actual = roundQty(mark.actual);
    return actual === roundQty(item.amount) ? { status: 'ok', actual } : { status: 'diff', actual, delta: roundQty(actual - Number(item.amount)) };
  };

  const handleSaveInspection = () => {
    const items = getInspectionItems();
    const diffs = items.map(item => ({ item, result: getInspectionResult(item) })).filter(({ result }) => result.status === 'diff');
    if (diffs.length === 0) { showAlert('안내', '보정할 불일치 항목이 없습니다.'); return; }
    const reason = `월간 점검(${inspectionMonth})`;
    showConfirm('점검 결과 반영', `불일치 ${diffs.length}건의 재고를 실제 수량으로 보정합니다.\n보정 내역은 반출입 기록에 '${reason}'으로 남습니다.`, async () => {
      setIsSubmitting(true);
      try {
        const now = Date.now();
        const entries = diffs.map(({ item, result }) => ({
          item, result,
          log: buildInventoryLogEntry(item, { type: 'ADJUST', amount: result.delta, beforeAmount: roundQty(item.amount), afterAmount: result.actual, reason, inventoryId: item.id }),
          patch: { amount: result.actual, lastAdjustedAt: now, lastAdjustedBy: auth?.currentUser?.email || 'admin', lastAdjustedReason: reason, lastAdjustedDelta: result.delta },
        }));
        if (!isDemoMode) {
          for (let i = 0; i < entries.length; i += 200) {
            const batch = writeBatch(db);
            entries.slice(i, i + 200).forEach(({ item, log, patch }) => {
              batch.update(docRef('inventory', item.id), patch);
              batch.set(doc(colRef('history')), log);
            });
            await batch.commit();
          }
        } else {
          setHistory(prev => [...entries.map(({ log }, idx) => ({ ...log, id: `INSP_${now}_${idx}` })), ...prev]);
        }
        setInventory(prev => prev.map(row => { const hit = entries.find(e => e.item.id === row.id); return hit ? { ...row, ...hit.patch } : row; }));
        entries.forEach(({ item }) => updateInspectionMark(item.id, { status: 'ok' }));
        invalidateLiveFetchCaches();
        showAlert('완료', `불일치 ${entries.length}건을 보정했습니다.`);
      } catch (e) {
        showAlert('오류', '점검 결과 저장 실패: ' + (e?.message || ''));
      } finally {
        setIsSubmitting(false);
      }
    });
  };

  const handleDownloadInspectionCsv = () => {
    const header = '점검월,저장소,선반,실험실,물질명,제조사,장부수량,실제수량,차이,단위,결과\n';
    const rows = getInspectionItems().map(item => {
      const r = getInspectionResult(item);
      return [inspectionMonth, item.storage, item.shelf || '미지정', item.labName, item.chemicalName, getManufacturerName(item.manufacturer) || '-',
        roundQty(item.amount), r.status ? r.actual : '', r.status === 'diff' ? r.delta : (r.status === 'ok' ? 0 : ''), item.unit || 'L',
        r.status === 'ok' ? '일치' : r.status === 'diff' ? '불일치' : '미확인'].map(v => csvEscapeText(String(v))).join(',');
    });
    downloadCSV(header + rows.join('\n'), `월간점검표_${inspectionStorage}_${inspectionMonth}.csv`);
  };

  // 기간별 보고: 저장소별 입고량·출고량·보관량·이용건수
  const loadPeriodReport = async () => {
    const { from, to } = reportRange;
    if (!from || !to || from > to) { showAlert('안내', '조회 기간을 확인해주세요.'); return; }
    setIsReportLoading(true);
    try {
      let rows;
      if (isDemoMode) {
        rows = history.filter(h => (h.actionDate || '') >= from && (h.actionDate || '') <= to);
      } else {
        // 같은 필드(actionDate) 범위 조회라 색인이 필요 없습니다.
        const snapshot = await getDocs(query(colRef('history'), where('actionDate', '>=', from), where('actionDate', '<=', to)));
        rows = snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
      }
      const report = STORAGE_NAMES.map(storage => {
        const inOut = rows.filter(h => h.storage === storage && (h.type === 'IN' || h.type === 'OUT') && h.status !== 'REJECTED');
        const sumL = (type) => roundQty(inOut.filter(h => h.type === type).reduce((acc, h) => acc + (getUnitInfo(h.unit).base === 'L' ? toBaseAmount(h.amount, h.unit) : 0), 0));
        const visits = new Set(inOut.map(h => h.originalReqId || h.historyGroupId || h.id)).size;
        const stored = sumByBaseUnit(inventory.filter(item => item.storage === storage && Number(item.amount) > 0)).L || 0;
        return { storage, room: STORAGE_HOURS[storage]?.room || '', inL: sumL('IN'), outL: sumL('OUT'), stored: roundQty(stored), visits };
      });
      setPeriodReport({ from, to, rows: report });
    } catch (e) {
      showAlert('오류', '보고 자료를 불러오지 못했습니다: ' + (e?.message || ''));
    } finally {
      setIsReportLoading(false);
    }
  };

  const periodReportTsv = () => {
    if (!periodReport) return '';
    const lines = [['위험물저장소', '입고량(ℓ)', '출고량(ℓ)', '보관량(ℓ)', '이용건수(건)'].join('\t')];
    periodReport.rows.forEach(r => lines.push([`${r.storage}${r.room}`, formatQty(r.inL), formatQty(r.outL), formatQty(r.stored), r.visits].join('\t')));
    return lines.join('\n');
  };

  const handleCopyPeriodReport = async () => {
    try {
      await navigator.clipboard.writeText(periodReportTsv());
      showAlert('복사 완료', '표를 복사했습니다. 한글·엑셀 표에 붙여넣으세요.');
    } catch {
      showAlert('안내', '이 브라우저에서는 복사가 막혀 있습니다. CSV로 내려받아 주세요.');
    }
  };

  const renderInspectionScreen = () => {
    const items = getInspectionItems();
    const results = items.map(item => ({ item, result: getInspectionResult(item) }));
    const checked = results.filter(r => r.result.status).length;
    const diffCount = results.filter(r => r.result.status === 'diff').length;
    const visible = inspectionOnlyUnchecked ? results.filter(r => !r.result.status) : results;
    const groups = [];
    visible.forEach(entry => {
      const shelf = entry.item.shelf || '미지정';
      const last = groups[groups.length - 1];
      if (last && last.shelf === shelf) last.entries.push(entry); else groups.push({ shelf, entries: [entry] });
    });
    const percent = items.length ? Math.round((checked / items.length) * 100) : 0;

    return (
      <div className="space-y-3 max-w-4xl">
        <div className="hidden md:block">
          <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2"><ClipboardCheck className="text-blue-600" /> 월간 점검 · 보고</h2>
          <p className="text-sm text-slate-500 mt-1">점검은 휴대폰으로 저장소에서 선반 순서대로 진행하면 편합니다. 진행 상황은 이 기기에 자동 저장됩니다.</p>
        </div>
        <div className="inline-flex rounded-lg bg-slate-100 p-1">
          {[['check', '월간 점검'], ['report', '기간별 보고']].map(([key, label]) => (
            <button key={key} onClick={() => setInspectionTab(key)} className={`px-4 py-1.5 rounded-md text-sm font-bold ${inspectionTab === key ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}>{label}</button>
          ))}
        </div>

        {inspectionTab === 'check' ? (
          <>
            <div className="sticky top-0 md:top-auto z-10 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <select value={inspectionStorage} onChange={e => setInspectionStorage(e.target.value)} className="border border-slate-300 rounded-lg px-2 py-2 text-sm font-bold bg-white">
                  {STORAGE_NAMES.map(st => <option key={st} value={st}>{st}</option>)}
                </select>
                <span className="text-xs text-slate-500">{inspectionMonth} 점검</span>
                <label className="ml-auto flex items-center gap-1.5 text-xs font-bold text-slate-600">
                  <input type="checkbox" checked={inspectionOnlyUnchecked} onChange={e => setInspectionOnlyUnchecked(e.target.checked)} /> 미확인만
                </label>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-emerald-500 transition-all" style={{ width: `${percent}%` }} /></div>
                <span className="text-xs font-bold text-slate-700 whitespace-nowrap">{checked} / {items.length}</span>
                {diffCount > 0 && <span className="text-xs font-bold text-amber-600 whitespace-nowrap">불일치 {diffCount}</span>}
              </div>
              <div className="flex gap-2">
                <button onClick={handleSaveInspection} disabled={diffCount === 0 || isSubmitting} className="flex-1 py-2 rounded-lg bg-amber-500 text-white text-sm font-bold disabled:opacity-40">불일치 {diffCount}건 보정 저장</button>
                <button onClick={handleDownloadInspectionCsv} className="px-3 py-2 rounded-lg border bg-white text-slate-700 text-sm font-bold flex items-center gap-1"><Download size={14} /> 점검표</button>
                <button onClick={() => showConfirm('점검 초기화', '이번 달 이 저장소의 점검 표시를 모두 지웁니다. (재고 수량은 바뀌지 않습니다)', () => { setInspectionMarks({}); try { window.localStorage.removeItem(inspectionStorageKey); } catch { /* 무시 */ } })} className="px-3 py-2 rounded-lg border bg-white text-slate-500 text-sm" aria-label="점검 초기화"><RotateCcw size={14} /></button>
              </div>
            </div>

            {items.length === 0 ? (
              <div className="bg-white rounded-xl border p-6 text-center text-slate-500 text-sm">이 저장소에 보관 중인 재고가 없습니다.</div>
            ) : visible.length === 0 ? (
              <div className="bg-emerald-50 rounded-xl border border-emerald-200 p-6 text-center text-emerald-700 font-bold text-sm">모든 품목을 확인했습니다. {diffCount > 0 ? '불일치 항목을 보정 저장해주세요.' : '수고하셨습니다!'}</div>
            ) : groups.map(group => (
              <div key={group.shelf} className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-3 py-1.5 bg-slate-50 border-b text-xs font-bold text-slate-600">선반 {group.shelf}</div>
                <div className="divide-y">
                  {group.entries.map(({ item, result }) => {
                    const mark = inspectionMarks[item.id];
                    const unit = item.unit || 'L';
                    return (
                      <div key={item.id} className={`px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 ${result.status === 'ok' ? 'bg-emerald-50/50' : result.status === 'diff' ? 'bg-amber-50' : ''}`}>
                        <div className="flex-1 min-w-0">
                          <div className="font-bold text-sm text-slate-800 truncate">{item.chemicalName}</div>
                          <div className="text-xs text-slate-500 truncate">{item.labName} · {getManufacturerName(item.manufacturer) || '-'}</div>
                          <div className="text-xs mt-0.5">장부 <b className="text-blue-700">{formatBottleDisplay(item.amount, unit, item.bottleSize, item.bottleUnit)}</b>
                            {result.status === 'diff' && <span className="ml-1 font-bold text-amber-700">→ 실제 {formatQty(result.actual)}{unit} ({result.delta > 0 ? '+' : ''}{formatQty(result.delta)})</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button type="button" onClick={() => updateInspectionMark(item.id, result.status === 'ok' && mark?.status === 'ok' ? null : { status: 'ok' })}
                            className={`px-3 py-2 rounded-lg text-sm font-bold border ${result.status === 'ok' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-emerald-700 border-emerald-300'}`}>✓ 일치</button>
                          <input type="number" min="0" step="0.1" inputMode="decimal" placeholder="실제 수량"
                            value={mark?.status === 'diff' ? mark.actual : ''}
                            onChange={e => updateInspectionMark(item.id, e.target.value === '' ? null : { status: 'diff', actual: e.target.value })}
                            className={`w-24 border rounded-lg px-2 py-2 text-sm ${result.status === 'diff' ? 'border-amber-400 bg-white' : 'border-slate-300'}`} />
                          <span className="text-xs text-slate-400">{unit}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        ) : (
          <div className="space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-3 flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">시작일
                <input type="date" value={reportRange.from} onChange={e => setReportRange(r => ({ ...r, from: e.target.value }))} className="border rounded-lg px-2 py-2 text-sm text-slate-800" />
              </label>
              <label className="flex flex-col gap-1 text-xs font-bold text-slate-500">종료일
                <input type="date" value={reportRange.to} onChange={e => setReportRange(r => ({ ...r, to: e.target.value }))} className="border rounded-lg px-2 py-2 text-sm text-slate-800" />
              </label>
              <button onClick={loadPeriodReport} disabled={isReportLoading} className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:opacity-60">{isReportLoading ? '불러오는 중...' : '조회'}</button>
            </div>
            {periodReport && (
              <div className="rounded-2xl border border-slate-200 bg-white p-3 md:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="text-sm font-bold text-slate-700">위험물 저장소 입출고량 및 이용건수 <span className="font-normal text-slate-500">({periodReport.from.replace(/-/g, '.')} ~ {periodReport.to.replace(/-/g, '.')})</span></div>
                  <div className="flex gap-2">
                    <button onClick={handleCopyPeriodReport} className="px-3 py-1.5 rounded-lg border bg-white text-slate-700 text-xs font-bold">표 복사</button>
                    <button onClick={() => downloadCSV(periodReportTsv().replace(/\t/g, ','), `저장소_입출고현황_${periodReport.from}_${periodReport.to}.csv`)} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1"><Download size={12} /> CSV</button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm border border-slate-300">
                    <thead className="bg-slate-100 text-xs text-slate-600">
                      <tr>{['위험물저장소', '입고량(ℓ)', '출고량(ℓ)', '보관량(ℓ)', '이용건수(건)'].map(h => <th key={h} className="border border-slate-300 px-2 py-2 whitespace-nowrap">{h}</th>)}</tr>
                    </thead>
                    <tbody>
                      {periodReport.rows.map(r => (
                        <tr key={r.storage} className="text-center">
                          <td className="border border-slate-300 px-2 py-2 font-bold whitespace-nowrap">{r.storage}{r.room}</td>
                          <td className="border border-slate-300 px-2 py-2">{formatQty(r.inL)}</td>
                          <td className="border border-slate-300 px-2 py-2">{formatQty(r.outL)}</td>
                          <td className="border border-slate-300 px-2 py-2">{formatQty(r.stored)}</td>
                          <td className="border border-slate-300 px-2 py-2">{r.visits}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[11px] text-slate-400 leading-4">입고량·출고량: 기간 내 승인된 반입·반출 합계 (L 단위) · 보관량: 조회 시점의 현재 재고 · 이용건수: 기간 내 승인된 반출입 신청 건수</p>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderMasterDataScreen = () => (
      <div className="space-y-4">
          <h2 className="text-xl md:text-2xl font-bold text-slate-800 flex items-center gap-2"><Database className="text-blue-600"/> 기초 데이터 관리</h2>
          
          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide">
              <button onClick={() => setMasterSubTab('labs')} className={`px-4 py-2 rounded-lg font-bold whitespace-nowrap transition ${masterSubTab === 'labs' ? 'bg-slate-800 text-white' : 'bg-white border text-slate-600 hover:bg-slate-50'}`}>실험실 목록</button>
              <button onClick={() => setMasterSubTab('chemicals')} className={`px-4 py-2 rounded-lg font-bold whitespace-nowrap transition ${masterSubTab === 'chemicals' ? 'bg-slate-800 text-white' : 'bg-white border text-slate-600 hover:bg-slate-50'}`}>위험물 사전</button>
              <button onClick={() => setMasterSubTab('manufacturers')} className={`px-4 py-2 rounded-lg font-bold whitespace-nowrap transition ${masterSubTab === 'manufacturers' ? 'bg-slate-800 text-white' : 'bg-white border text-slate-600 hover:bg-slate-50'}`}>제조사 관리</button>
          </div>

          <div className="bg-white rounded-xl shadow border overflow-x-auto">
              {masterSubTab === 'labs' && (
                  <div className="p-4">
                      <div className="flex flex-wrap justify-end gap-2 mb-3">
                    <label className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-bold shadow-sm hover:bg-green-700 transition cursor-pointer flex items-center gap-1.5">
                      <Upload size={14}/> CSV 일괄 업로드
                      <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={async (e) => {
                        const file = e.target.files[0]; if (!file) return;
                        try {
                          const rows = await parseFileToRows(file);
                          let count = 0;
                          const validStorages = ['제1공학관', '제1과학기술관', '동물실험동'];
                          for (const parts of rows) {
                            const labData = { 
                              name: String(parts[0] || '').trim(), 
                              loc: String(parts[1] || '').trim(), 
                              ext: String(parts[2] || '').trim(), 
                              storage: validStorages.includes(String(parts[3] || '').trim()) ? String(parts[3]).trim() : '제1공학관'
                            };
                            if (!labData.name) continue;
                            if (isDemoMode) { setLabs(prev => [...prev, { id: String(Date.now() + count), ...labData }]); }
                            else { try { await addDoc(colRef('labs'), labData); } catch(err) { console.error(err); } }
                            count++;
                          }
                          if (!isDemoMode) { await bumpMasterVersion(); await loadStaticReferenceData({ force: true }); }
                          showAlert("완료", `실험실 ${count}건이 업로드되었습니다.`);
                        } catch(err) { showAlert("오류", "파일 읽기 실패: " + err.message); }
                        e.target.value = '';
                      }}/>
                    </label>
                    <a href="data:text/csv;charset=utf-8,%EF%BB%BF%EC%8B%A4%ED%97%98%EC%8B%A4%EB%AA%85%2C%EC%9C%84%EC%B9%98%2C%EB%82%B4%EC%84%A0%EB%B2%88%ED%98%B8%2C%EA%B8%B0%EB%B3%B8%EC%A0%80%EC%9E%A5%EC%86%8C%0A%EC%97%B0%EA%B5%AC%EC%8B%A4A%2C101%ED%98%B8%2C1234%2C%EC%A0%9C1%EA%B3%B5%ED%95%99%EA%B4%80" download="실험실_업로드양식.csv" className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg text-sm font-bold hover:bg-slate-300 transition flex items-center gap-1.5">
                      <FileSpreadsheet size={14}/> 양식 다운로드
                    </a>
                    <button onClick={() => setMasterAddModal({isOpen: true, type: 'lab'})} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-bold shadow-sm hover:bg-blue-700 transition">+ 직접 추가</button>
                  </div>
                      <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 border-b text-xs text-slate-500"><tr><th className="p-2 md:p-3">실험실명</th><th className="p-2 md:p-3 hidden sm:table-cell">위치</th><th className="p-2 md:p-3 whitespace-nowrap">내선</th><th className="p-2 md:p-3 whitespace-nowrap">저장소</th><th className="p-2 md:p-3 text-center w-px">삭제</th></tr></thead>
                          <tbody className="divide-y">{[...labs].sort((a,b) => (a.name||"").localeCompare(b.name||"","ko")).map(l => (
                              <tr key={l.id} className="hover:bg-slate-50">
                                  <td className="p-2 md:p-3 font-bold">{l.name}</td>
                                  <td className="p-2 md:p-3 hidden sm:table-cell">{l.loc}</td>
                                  <td className="p-2 md:p-3 whitespace-nowrap">{l.ext}</td>
                                  <td className="p-2 md:p-3 text-blue-600 font-medium whitespace-nowrap">{l.storage}</td>
                                  <td className="p-2 md:p-3 text-center">
                                      <button onClick={() => handleDeleteMasterData('lab', l.id)} className="text-slate-400 hover:text-red-500 transition p-1 rounded hover:bg-red-50"><Trash2 size={16}/></button>
                                  </td>
                              </tr>
                          ))}</tbody>
                      </table>
                  </div>
              )}
              {masterSubTab === 'chemicals' && (
                  <div className="p-4">
                      <div className="flex flex-wrap justify-end gap-2 mb-3">
                    <label className="px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-bold shadow-sm hover:bg-green-700 transition cursor-pointer flex items-center gap-1.5">
                      <Upload size={14}/> CSV 일괄 업로드
                      <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={async (e) => {
                        const file = e.target.files[0]; if (!file) return;
                        try {
                          const rows = await parseFileToRows(file);
                          let count = 0;
                          for (const parts of rows) {
                            // ✅ 모르는 성상은 '1석유류(비)'로 넣지 않고 '미지정'으로 등록 → 나중에 확인 가능
                            const rawType = normalizeChemicalType(String(parts[2] || '').trim());
                            const chemData = { 
                              cas: String(parts[0] || '-').trim() || '-', 
                              name: String(parts[1] || '').trim(), 
                              type: CHEM_TYPE_OPTIONS.includes(rawType) ? rawType : '미지정'
                            };
                            if (!chemData.name) continue;
                            const duplicate = chemicals.find(c => c.name === chemData.name);
                            if (duplicate) continue;
                            if (isDemoMode) { setChemicals(prev => [...prev, { id: String(Date.now() + count), ...chemData }]); }
                            else { try { await addDoc(colRef('chemicals'), chemData); } catch(err) { console.error(err); } }
                            count++;
                          }
                          if (!isDemoMode) { await bumpMasterVersion(); await loadStaticReferenceData({ force: true }); }
                          showAlert("완료", `위험물 ${count}건이 업로드되었습니다.`);
                        } catch(err) { showAlert("오류", "파일 읽기 실패: " + err.message); }
                        e.target.value = '';
                      }}/>
                    </label>
                    <a href="data:text/csv;charset=utf-8,%EF%BB%BF CAS No.%2C%EB%AC%BC%EC%A7%88%EB%AA%85%2C%EC%84%B1%EC%83%81%0A67-64-1%2CAcetone%2C1%EC%84%9D%EC%9C%A0%EB%A5%98(%EC%88%98)" download="위험물_업로드양식.csv" className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg text-sm font-bold hover:bg-slate-300 transition flex items-center gap-1.5">
                      <FileSpreadsheet size={14}/> 양식 다운로드
                    </a>
                    <button onClick={() => setMasterAddModal({isOpen: true, type: 'chemical'})} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-bold shadow-sm hover:bg-blue-700 transition">+ 직접 추가</button>
                  </div>
                      <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 border-b text-xs text-slate-500"><tr><th className="p-2 md:p-3 hidden sm:table-cell">CAS No.</th><th className="p-2 md:p-3">물질명</th><th className="p-2 md:p-3 whitespace-nowrap">성상</th><th className="p-2 md:p-3 text-center w-px">삭제</th></tr></thead>
                          <tbody className="divide-y">{[...chemicals].sort((a,b) => (a.name||"").localeCompare(b.name||"")).map((c, i) => (
                              <tr key={c.id || i} className="hover:bg-slate-50">
                                  <td className="p-2 md:p-3 text-slate-500 hidden sm:table-cell whitespace-nowrap">{c.cas}</td>
                                  <td className="p-2 md:p-3 font-bold">{c.name}</td>
                                  <td className="p-2 md:p-3 whitespace-nowrap"><span className="bg-slate-100 px-2 py-1 rounded text-xs">{c.type}</span></td>
                                  <td className="p-2 md:p-3 text-center">
                                      <button onClick={() => handleDeleteMasterData('chemical', c.id || c.name)} className="text-slate-400 hover:text-red-500 transition p-1 rounded hover:bg-red-50"><Trash2 size={16}/></button>
                                  </td>
                              </tr>
                          ))}</tbody>
                      </table>
                  </div>
              )}
              {masterSubTab === 'manufacturers' && (
                  <div className="p-4">
                      <div className="flex flex-wrap gap-2 mb-4">
                          {[...manufacturers].sort((a,b) => { const na = typeof a === "object" ? a.name : a; const nb = typeof b === "object" ? b.name : b; return na.localeCompare(nb,"ko"); }).map((m) => {
                              const name = typeof m === 'object' ? m.name : m;
                              const id = typeof m === 'object' ? m.id : name; 
                              return (
                                <span key={id} className="group relative bg-blue-50 text-blue-800 border border-blue-200 px-3 py-1.5 rounded-full text-sm font-medium flex items-center gap-1 hover:bg-blue-100 pr-8 transition">
                                    {name}
                                    <button onClick={() => handleDeleteMasterData('manufacturer', id)} className="absolute right-1 p-1 text-blue-400 hover:text-red-500 rounded-full hover:bg-white"><X size={14}/></button>
                                </span>
                              );
                          })}
                          <label className="bg-green-600 text-white px-3 py-1.5 rounded-full text-sm font-bold shadow-sm hover:bg-green-700 transition cursor-pointer flex items-center gap-1">
                            <Upload size={12}/> CSV 업로드
                            <input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={async (e) => {
                              const file = e.target.files[0]; if (!file) return;
                              try {
                                const rows = await parseFileToRows(file);
                                let count = 0;
                                // ✅ 실패 건수 추적
                                let failCount = 0;
                                for (const parts of rows) {
                                  const name = String(parts[0] || '').trim();
                                  if (!name || manufacturers.some(m => normalizeChemicalKey(getManufacturerName(m)) === normalizeChemicalKey(name))) continue;
                                  if (isDemoMode) {
                                    setManufacturers(prev => [...prev, { id: String(Date.now() + count), name }]);
                                    count++;
                                  } else {
                                    try {
                                      await addDoc(colRef('manufacturers'), { name });
                                      count++;
                                    } catch(err) {
                                      // ✅ 오류 무시 대신 실패 카운트
                                      console.error('제조사 저장 실패:', name, err);
                                      failCount++;
                                    }
                                  }
                                }
                                if (!isDemoMode) { await bumpMasterVersion(); await loadStaticReferenceData({ force: true }); }
                                if (failCount > 0) {
                                  showAlert("완료 (일부 실패)", `제조사 ${count}건 업로드 완료, ${failCount}건 실패`);
                                } else {
                                  showAlert("완료", `제조사 ${count}건 업로드 완료`);
                                }
                              } catch(err) { showAlert("오류", "파일 읽기 실패: " + err.message); }
                              e.target.value = '';
                            }}/>
                          </label>
                          <button onClick={() => setMasterAddModal({isOpen: true, type: 'manufacturer'})} className="bg-blue-600 text-white px-3 py-1.5 rounded-full text-sm font-bold shadow-sm hover:bg-blue-700 transition">+ 직접 추가</button>
                      </div>
                  </div>
              )}
          </div>

          {/* 추가 모달창 */}
          {masterAddModal.isOpen && (
              <div className="fixed inset-0 bg-black/60 z-[100] flex items-center justify-center p-4">
                  <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95">
                      <h3 className="text-xl font-bold mb-4 text-slate-800">
                          {masterAddModal.type === 'lab' ? '새 실험실 추가' : masterAddModal.type === 'chemical' ? '새 위험물 추가' : '새 제조사 추가'}
                      </h3>
                      
                      <div className="space-y-4 mb-6">
                          {masterAddModal.type === 'lab' && (
                              <>
                                  <div><label className="block text-sm font-medium text-slate-700 mb-1">실험실명</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newLabData.name} onChange={e=>setNewLabData({...newLabData, name:e.target.value})} /></div>
                                  <div><label className="block text-sm font-medium text-slate-700 mb-1">위치 (호수)</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newLabData.loc} onChange={e=>setNewLabData({...newLabData, loc:e.target.value})} /></div>
                                  <div><label className="block text-sm font-medium text-slate-700 mb-1">내선번호</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newLabData.ext} onChange={e=>setNewLabData({...newLabData, ext:e.target.value})} /></div>
                                  <div>
                                      <label className="block text-sm font-medium text-slate-700 mb-1">기본 저장소</label>
                                      <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newLabData.storage} onChange={e=>setNewLabData({...newLabData, storage:e.target.value})}>
                                          {['제1공학관', '제1과학기술관', '동물실험동', '기타'].map(s=><option key={s} value={s}>{s}</option>)}
                                      </select>
                                  </div>
                              </>
                          )}
                          {masterAddModal.type === 'chemical' && (
                              <>
                                  <div><label className="block text-sm font-medium text-slate-700 mb-1">CAS No.</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newChemData.cas} onChange={e=>setNewChemData({...newChemData, cas:e.target.value})} placeholder="예: 67-64-1"/></div>
                                  <div><label className="block text-sm font-medium text-slate-700 mb-1">물질명</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newChemData.name} onChange={e=>setNewChemData({...newChemData, name:e.target.value})} /></div>
                                  <div>
                                      <label className="block text-sm font-medium text-slate-700 mb-1">성상 (분류)</label>
                                      <select className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newChemData.type} onChange={e=>setNewChemData({...newChemData, type:e.target.value})}>
                                          {CHEM_TYPE_OPTIONS.filter(t => t !== '미지정').map(t=><option key={t} value={t}>{t}</option>)}
                                      </select>
                                  </div>
                              </>
                          )}
                          {masterAddModal.type === 'manufacturer' && (
                              <div><label className="block text-sm font-medium text-slate-700 mb-1">제조사명</label><input type="text" className="w-full border p-2 rounded focus:ring-2 focus:ring-blue-500" value={newManufacturer} onChange={e=>setNewManufacturer(e.target.value)} placeholder="예: 덕산약품공업"/></div>
                          )}
                      </div>

                      <div className="flex gap-3 justify-end">
                          <button onClick={() => setMasterAddModal({isOpen: false, type: ''})} className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 font-medium">취소</button>
                          <button onClick={handleSaveMasterData} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium">저장</button>
                      </div>
                  </div>
              </div>
          )}
      </div>
  );

  return (
    <div className="flex h-screen bg-slate-50 font-sans text-slate-800">
      {renderModal()}
      {renderInvEditModal()}
      {renderInventoryRecordEditModal()}
      {renderInventoryAdjustModal()}
      {renderShelfMoveModal()}
      {renderLedgerModal()}
      {renderSubmittingOverlay()}
      {!currentUser ? renderLoginScreen() : (
          <>
             {renderSidebar()}
             <div className="flex-1 flex flex-col overflow-hidden h-screen w-full">
                 <header className="md:hidden bg-white border-b px-4 py-3 flex justify-between items-center sticky top-0 z-20 shadow-sm">
                     <div className="min-w-0">
                        <h1 className="font-bold text-base text-slate-800 truncate">{PAGE_TITLES[activeTab] || '위험물 관리'}</h1>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-400"><span className={`w-1.5 h-1.5 rounded-full ${syncStatus.dot}`}></span>{currentUser === 'admin' ? '관리자' : '실험실 사용자'} · {syncStatus.label}</div>
                     </div>
                     <button onClick={() => setIsMobileMenuOpen(true)} className="p-2 bg-slate-100 rounded-lg text-slate-600 hover:bg-slate-200 transition" aria-label="메뉴 열기">
                         <Menu size={22} />
                     </button>
                 </header>
                 {isDemoMode && (
                     <div className="bg-orange-500 text-white text-xs font-bold px-4 py-2 flex items-center gap-2">
                         <WifiOff size={14} className="flex-shrink-0" /> 데모 모드: 서버에 연결되지 않아 지금 입력하는 내용은 저장되지 않습니다. 인터넷 연결을 확인한 뒤 새로고침해주세요.
                     </div>
                 )}
                 
                 <main className="flex-1 overflow-y-auto p-4 md:p-8 w-full">
                    {activeTab === 'dashboard' && renderDashboardScreen()}
                    {activeTab === 'notices' && renderNoticesScreen()}
                    {activeTab === 'approvals' && renderApprovalScreen()}
                    {activeTab === 'request' && renderRequestFormScreen()}
                    {activeTab === 'admin_inventory' && renderAdminInventoryScreen()}
                    {activeTab === 'public_status' && renderStorageStatusScreen()}
                    {activeTab === 'my_requests' && renderMyRequestsScreen()}
                    {activeTab === 'history' && renderHistoryScreen()}
                    {currentUser === 'admin' && activeTab === 'inspection' && renderInspectionScreen()}
                    {activeTab === 'masterData' && renderMasterDataScreen()}
                 </main>
             </div>
          </>
      )}
    </div>
  );
}
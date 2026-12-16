import type { Client } from '@/types/client';
import {
    DEFAULT_BAWANG_BRANDS,
    type BawangBrandTally,
    type HitungBawangEvent,
    type HitungBawangLogType,
    type HitungBawangSpeechMode,
    type HitungBawangStatus,
} from '@/types/hitung-bawang';

export interface HitungBawangEngineState {
    senderName: string;
    senderId?: string;
    activeBrand: string;
    brands: BawangBrandTally[];
    totalCount: number;
    status: HitungBawangStatus;
    pendingJumpTarget?: number | null;
}

export interface EngineContextOptions {
    knownClients?: Array<Pick<Client, 'id' | 'name'>>;
    knownBrands?: string[];
    speechMode?: HitungBawangSpeechMode;
    recentEvents?: HitungBawangEvent[];
}

export type EngineSoundCue = 'none' | 'tick' | 'milestone' | 'error' | 'command' | 'close';

export interface EngineActionResult {
    nextState: HitungBawangEngineState;
    event: HitungBawangEvent | null;
    speechText: string;
    shouldSpeak: boolean;
    soundCue: EngineSoundCue;
    commandType: HitungBawangLogType | 'ignored';
    needsConfirmJump?: number | null;
    senderSwitchRequested?: {
        senderName: string;
        senderId?: string;
    };
}

function makeEventId(): string {
    return `ev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function recalculateTotalCount(brands: BawangBrandTally[]): number {
    return brands.reduce((sum, b) => sum + (Number(b.count) || 0), 0);
}

export function getActiveBrandCount(state: HitungBawangEngineState): number {
    if (!state.activeBrand) return 0;
    const hit = state.brands.find(
        (b) => b.brandName.toLowerCase() === state.activeBrand.toLowerCase()
    );
    return hit ? hit.count : 0;
}

function upsertBrandCount(
    brands: BawangBrandTally[],
    brandName: string,
    newCount: number,
    nowMs: number = Date.now()
): BawangBrandTally[] {
    const idx = brands.findIndex(
        (b) => b.brandName.toLowerCase() === brandName.toLowerCase()
    );
    const safeCount = Math.max(0, Math.round(newCount));
    if (idx >= 0) {
        return brands.map((b, i) =>
            i === idx ? { ...b, count: safeCount, updatedAt: nowMs } : b
        );
    }
    return [...brands, { brandName, count: safeCount, updatedAt: nowMs }];
}

// ==========================================
// 1. INDONESIAN NUMBER CONVERSION & PARSING
// ==========================================

const ONES_WORDS = [
    '',
    'satu',
    'dua',
    'tiga',
    'empat',
    'lima',
    'enam',
    'tujuh',
    'delapan',
    'sembilan',
    'sepuluh',
    'sebelas',
];

export function numberToIndonesianWords(n: number): string {
    const num = Math.round(n);
    if (num < 0) return `minus ${numberToIndonesianWords(Math.abs(num))}`;
    if (num === 0) return 'nol';
    if (num < 12) return ONES_WORDS[num];
    if (num < 20) return `${ONES_WORDS[num - 10]} belas`;
    if (num < 100) {
        const tens = Math.floor(num / 10);
        const rem = num % 10;
        return rem > 0 ? `${ONES_WORDS[tens]} puluh ${ONES_WORDS[rem]}` : `${ONES_WORDS[tens]} puluh`;
    }
    if (num < 200) {
        const rem = num % 100;
        return rem > 0 ? `seratus ${numberToIndonesianWords(rem)}` : 'seratus';
    }
    if (num < 1000) {
        const hundreds = Math.floor(num / 100);
        const rem = num % 100;
        return rem > 0
            ? `${ONES_WORDS[hundreds]} ratus ${numberToIndonesianWords(rem)}`
            : `${ONES_WORDS[hundreds]} ratus`;
    }
    if (num < 2000) {
        const rem = num % 1000;
        return rem > 0 ? `seribu ${numberToIndonesianWords(rem)}` : 'seribu';
    }
    if (num < 100000) {
        const thousands = Math.floor(num / 1000);
        const rem = num % 1000;
        return rem > 0
            ? `${numberToIndonesianWords(thousands)} ribu ${numberToIndonesianWords(rem)}`
            : `${numberToIndonesianWords(thousands)} ribu`;
    }
    return String(num);
}

const WORD_UNIT_MAP: Record<string, number> = {
    nol: 0,
    kosong: 0,
    satu: 1,
    siji: 1,
    esa: 1,
    dua: 2,
    tiga: 3,
    empat: 4,
    mpat: 4,
    pat: 4,
    lima: 5,
    enam: 6,
    nam: 6,
    tujuh: 7,
    tuju: 7,
    delapan: 8,
    lapan: 8,
    dlapan: 8,
    sembilan: 9,
};

const FIXED_VALUE_MAP: Record<string, number> = {
    sepuluh: 10,
    sebelas: 11,
    seratus: 100,
    seribu: 1000,
};

/**
 * Extract spoken Indonesian numbers and/or digits cleanly, preserving:
 * - Compound phrases: "dua puluh lima" -> [25], "seratus dua belas" -> [112]
 * - Multi-number counting in one breath: "satu dua tiga empat" -> [1, 2, 3, 4],
 *   "dua puluh satu dua puluh dua" -> [21, 22], "21, 22, 23" -> [21, 22, 23]
 */
export function extractIndonesianNumbers(rawText: string): number[] {
    const normalized = String(rawText || '')
        .toLowerCase()
        .replace(/([,;:.!?/]+)/g, ' $1 ')
        .trim();

    if (!normalized) return [];

    const tokens = normalized.split(/\s+/).filter(Boolean);
    const results: number[] = [];

    let acc: number | null = null;
    let pendingUnit: number | null = null;

    const flush = () => {
        if (acc !== null || pendingUnit !== null) {
            results.push((acc ?? 0) + (pendingUnit ?? 0));
            acc = null;
            pendingUnit = null;
        }
    };

    for (const rawTok of tokens) {
        if (/^[,;:.!?/]+$/.test(rawTok)) {
            flush();
            continue;
        }

        const tok = rawTok === 'pulu' ? 'puluh' : rawTok === 'blas' ? 'belas' : rawTok;

        if (/^\d+$/.test(tok)) {
            flush();
            const parsed = parseInt(tok, 10);
            if (!isNaN(parsed) && parsed <= 99999) {
                results.push(parsed);
            }
            continue;
        }

        if (tok === 'belas') {
            if (pendingUnit !== null && pendingUnit >= 2 && pendingUnit <= 9) {
                const teen = pendingUnit + 10;
                pendingUnit = null;
                if (acc !== null && acc >= 100 && acc % 100 === 0) {
                    acc += teen;
                    flush();
                } else {
                    flush();
                    results.push(teen);
                }
            } else {
                flush();
            }
            continue;
        }

        if (tok === 'puluh') {
            const mult = pendingUnit !== null ? pendingUnit : 1;
            pendingUnit = null;
            if (acc !== null && acc >= 100 && acc % 100 === 0) {
                acc += mult * 10;
            } else {
                flush();
                acc = mult * 10;
            }
            continue;
        }

        if (tok === 'ratus') {
            const mult = pendingUnit !== null ? pendingUnit : 1;
            pendingUnit = null;
            if (acc !== null && acc >= 1000 && acc % 1000 === 0) {
                acc += mult * 100;
            } else {
                flush();
                acc = mult * 100;
            }
            continue;
        }

        if (tok === 'ribu') {
            const mult: number = (acc ?? 0) + (pendingUnit ?? (acc === null ? 1 : 0));
            acc = mult * 1000;
            pendingUnit = null;
            continue;
        }

        if (tok in FIXED_VALUE_MAP) {
            const val = FIXED_VALUE_MAP[tok];
            if (val === 10 || val === 11) {
                if (acc !== null && acc >= 100 && acc % 100 === 0) {
                    acc += val;
                    flush();
                } else {
                    flush();
                    results.push(val);
                }
            } else if (val === 100) {
                if (acc !== null && acc >= 1000 && acc % 1000 === 0 && pendingUnit === null) {
                    acc += 100;
                } else {
                    flush();
                    acc = 100;
                }
            } else if (val === 1000) {
                flush();
                acc = 1000;
            }
            continue;
        }

        if (tok in WORD_UNIT_MAP) {
            const unit = WORD_UNIT_MAP[tok];
            if (pendingUnit !== null) {
                // Previous unit had no multiplier after it (e.g. "dua puluh satu | dua puluh dua" or "satu | dua")
                flush();
            }
            if (acc !== null) {
                // Could be ones digit after tens/hundreds/thousands ("dua puluh | lima" or "seratus | lima")
                pendingUnit = unit;
            } else {
                pendingUnit = unit;
            }
            continue;
        }

        // Any non-number word acts as boundary so distant numbers don't accidentally merge
        flush();
    }

    flush();
    return results;
}

// ==========================================
// 2. ENTITY MATCHING (CLIENTS & BRANDS)
// ==========================================

export function matchKnownSender(
    spokenName: string,
    knownClients: Array<Pick<Client, 'id' | 'name'>> = []
): { senderName: string; senderId?: string; matchedKnown: boolean } {
    const clean = spokenName.replace(/[^a-zA-Z0-9\s.&'-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return { senderName: '', matchedKnown: false };

    const q = clean.toLowerCase();
    // 1. Exact match
    const exact = knownClients.find((c) => c.name.trim().toLowerCase() === q);
    if (exact) return { senderName: exact.name, senderId: exact.id, matchedKnown: true };

    // 2. Substring match (either contains)
    const partials = knownClients
        .filter((c) => {
            const cn = c.name.trim().toLowerCase();
            return cn.includes(q) || (cn.length >= 3 && q.includes(cn));
        })
        .sort((a, b) => a.name.length - b.name.length);
    if (partials.length > 0) {
        return { senderName: partials[0].name, senderId: partials[0].id, matchedKnown: true };
    }

    // 3. Title-case spoken custom sender
    const titled = clean
        .split(' ')
        .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ');
    return { senderName: titled, matchedKnown: false };
}

export function matchKnownBrand(
    spokenBrand: string,
    knownBrands: string[] = DEFAULT_BAWANG_BRANDS
): string {
    const clean = spokenBrand.replace(/[^a-zA-Z0-9\s.&'-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';

    const q = clean.toLowerCase();
    const exact = knownBrands.find((b) => b.trim().toLowerCase() === q);
    if (exact) return exact;

    const partial = knownBrands
        .filter((b) => {
            const bn = b.trim().toLowerCase();
            return bn.includes(q) || (bn.length >= 3 && q.includes(bn));
        })
        .sort((a, b) => a.length - b.length);
    if (partial.length > 0) return partial[0];

    // Word token match (e.g. "nganjuk" -> "Super Nganjuk", "bima" -> "Bima Brebes")
    const qWords = q.split(' ').filter((w) => w.length >= 3);
    if (qWords.length > 0) {
        const wordHit = knownBrands.find((b) => {
            const bn = b.toLowerCase();
            return qWords.some((qw) => bn.includes(qw));
        });
        if (wordHit) return wordHit;
    }

    return clean
        .split(' ')
        .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ');
}

// ==========================================
// 3. DETERMINISTIC STATE TRANSITIONS
// ==========================================

export function applySelectBrand(
    state: HitungBawangEngineState,
    rawBrand: string,
    knownBrands: string[] = DEFAULT_BAWANG_BRANDS,
    spokenText: string = ''
): EngineActionResult {
    const resolvedBrand = matchKnownBrand(rawBrand, knownBrands);
    if (!resolvedBrand) {
        return {
            nextState: state,
            event: null,
            speechText: 'Sebutkan nama merek bawangnya, misalnya Bima Brebes atau Super Nganjuk.',
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    const prevBrand = state.activeBrand;
    const prevCount = getActiveBrandCount(state);
    const existing = state.brands.find(
        (b) => b.brandName.toLowerCase() === resolvedBrand.toLowerCase()
    );
    const nextBrandCount = existing ? existing.count : 0;
    const nextBrands = existing
        ? state.brands
        : upsertBrandCount(state.brands, resolvedBrand, 0);

    const nextState: HitungBawangEngineState = {
        ...state,
        activeBrand: resolvedBrand,
        brands: nextBrands,
        totalCount: recalculateTotalCount(nextBrands),
        pendingJumpTarget: null,
    };

    const speechText = existing
        ? `Ganti merek ke ${resolvedBrand}, lanjut dari ${numberToIndonesianWords(nextBrandCount)} karung. Berikutnya ${numberToIndonesianWords(nextBrandCount + 1)}.`
        : prevBrand && prevCount > 0
          ? `Merek ${prevBrand} tersimpan ${numberToIndonesianWords(prevCount)} karung. Sekarang hitung ${resolvedBrand} mulai dari nol, lanjut satu.`
          : `Merek ${resolvedBrand} dipilih. Siap hitung, mulai satu.`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'switch_brand',
        brandName: resolvedBrand,
        previousCount: prevCount,
        newCount: nextBrandCount,
        spokenText: spokenText || `Pilih merek ${resolvedBrand}`,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'switch_brand',
    };
}

export function applyPauseSession(
    state: HitungBawangEngineState,
    spokenText: string = 'Berhenti sementara'
): EngineActionResult {
    const curCount = getActiveBrandCount(state);
    const brand = state.activeBrand || 'sesi';
    const nextState: HitungBawangEngineState = {
        ...state,
        status: 'paused',
        pendingJumpTarget: null,
    };

    const speechText = state.activeBrand
        ? `Hitungan dihentikan sementara di angka ${numberToIndonesianWords(curCount)} karung untuk ${brand}. Total pengirim ${numberToIndonesianWords(state.totalCount)} karung. Bilang lanjut jika siap mulai lagi.`
        : `Sesi hitungan dihentikan sementara. Bilang lanjut jika siap mulai lagi.`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'pause',
        brandName: state.activeBrand || '-',
        previousCount: curCount,
        newCount: curCount,
        spokenText,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'pause',
    };
}

export function applyResumeSession(
    state: HitungBawangEngineState,
    spokenText: string = 'Lanjutkan hitungan'
): EngineActionResult {
    const curCount = getActiveBrandCount(state);
    const nextState: HitungBawangEngineState = {
        ...state,
        status: 'active',
        pendingJumpTarget: null,
    };

    let speechText = 'Hitungan dilanjutkan.';
    if (state.senderName && state.activeBrand) {
        speechText = `Lanjutkan hitungan ${state.activeBrand} untuk ${state.senderName} dari ${numberToIndonesianWords(curCount)}. Silakan ${numberToIndonesianWords(curCount + 1)}.`;
    } else if (state.senderName) {
        speechText = `Sesi ${state.senderName} dilanjutkan. Pilih merek bawang terlebih dahulu.`;
    } else {
        speechText = 'Sesi dilanjutkan. Silakan pilih pengirim dan merek bawang.';
    }

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'resume',
        brandName: state.activeBrand || '-',
        previousCount: curCount,
        newCount: curCount,
        spokenText,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'resume',
    };
}

export function applyQueryStatus(
    state: HitungBawangEngineState,
    spokenText: string = 'Sekarang hitungan ke berapa'
): EngineActionResult {
    const curCount = getActiveBrandCount(state);
    const total = recalculateTotalCount(state.brands);

    let speechText = '';
    if (!state.senderName) {
        speechText = 'Belum ada pengirim yang dipilih. Silakan sebutkan nama pengirim bawang.';
    } else if (!state.activeBrand) {
        speechText = `Pengirim ${state.senderName}, total saat ini ${numberToIndonesianWords(total)} karung. Merek aktif belum dipilih.`;
    } else {
        const statusPrefix =
            state.status === 'paused'
                ? 'Posisi sedang dijeda. '
                : state.status === 'completed'
                  ? 'Sesi sudah ditutup. '
                  : '';
        const otherPart =
            state.brands.filter((b) => b.count > 0).length > 1
                ? ` Total semua merek untuk ${state.senderName}: ${numberToIndonesianWords(total)} karung.`
                : '';
        const nextHint =
            state.status === 'active'
                ? ` Berikutnya ${numberToIndonesianWords(curCount + 1)}.`
                : '';
        speechText = `${statusPrefix}Merek ${state.activeBrand} sekarang di hitungan ke ${numberToIndonesianWords(curCount)}.${otherPart}${nextHint}`;
    }

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'query_status',
        brandName: state.activeBrand || '-',
        previousCount: curCount,
        newCount: curCount,
        spokenText,
        aiResponse: speechText,
    };

    return {
        nextState: state,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'query_status',
    };
}

export function applyCloseSession(
    state: HitungBawangEngineState,
    spokenText: string = 'Tutup sesi pengirim'
): EngineActionResult {
    const curCount = getActiveBrandCount(state);
    const total = recalculateTotalCount(state.brands);
    const nonZero = state.brands.filter((b) => b.count > 0);

    const nextState: HitungBawangEngineState = {
        ...state,
        totalCount: total,
        status: 'completed',
        pendingJumpTarget: null,
    };

    const brandDetails =
        nonZero.length > 0
            ? nonZero.map((b) => `${b.brandName} ${numberToIndonesianWords(b.count)}`).join(', ')
            : 'belum ada karung tercatat';

    const senderLabel = state.senderName || 'pengirim ini';
    const speechText = `Sesi hitungan ${senderLabel} ditutup dan disimpan. Rincian: ${brandDetails}. Total keseluruhan ${numberToIndonesianWords(total)} karung.`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'close',
        brandName: state.activeBrand || '-',
        previousCount: curCount,
        newCount: curCount,
        spokenText,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'close',
        commandType: 'close',
    };
}

export function applyExactCount(
    state: HitungBawangEngineState,
    targetCount: number,
    spokenText: string = '',
    reasonLabel?: string
): EngineActionResult {
    if (!state.senderName || !state.activeBrand) {
        return {
            nextState: state,
            event: null,
            speechText: !state.senderName
                ? 'Pilih pengirim bawang dulu sebelum mengubah hitungan.'
                : 'Pilih merek bawang dulu sebelum mengubah hitungan.',
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    const prevCount = getActiveBrandCount(state);
    const nextCount = Math.max(0, Math.round(targetCount));
    const nextBrands = upsertBrandCount(state.brands, state.activeBrand, nextCount);
    const nextTotal = recalculateTotalCount(nextBrands);

    const nextState: HitungBawangEngineState = {
        ...state,
        status: state.status === 'completed' ? 'active' : state.status,
        brands: nextBrands,
        totalCount: nextTotal,
        pendingJumpTarget: null,
    };

    const speechText = reasonLabel
        ? `${reasonLabel} Hitungan ${state.activeBrand} disesuaikan jadi ${numberToIndonesianWords(nextCount)}. Lanjut ${numberToIndonesianWords(nextCount + 1)}.`
        : `Siap, hitungan ${state.activeBrand} dikoreksi jadi ${numberToIndonesianWords(nextCount)}. Lanjut ${numberToIndonesianWords(nextCount + 1)}.`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'correction',
        brandName: state.activeBrand,
        previousCount: prevCount,
        newCount: nextCount,
        spokenText: spokenText || `Koreksi jadi ${nextCount}`,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'correction',
    };
}

export function applyDeltaCount(
    state: HitungBawangEngineState,
    delta: number,
    type: 'count' | 'batch_add' | 'correction' = 'correction',
    spokenText: string = '',
    speechMode: HitungBawangSpeechMode = 'errors_and_milestones'
): EngineActionResult {
    if (!state.senderName || !state.activeBrand) {
        return {
            nextState: state,
            event: null,
            speechText: !state.senderName
                ? 'Pilih pengirim bawang dulu sebelum menghitung.'
                : 'Pilih merek bawang dulu sebelum menghitung.',
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    const prevCount = getActiveBrandCount(state);
    const nextCount = Math.max(0, prevCount + Math.round(delta));
    const nextBrands = upsertBrandCount(state.brands, state.activeBrand, nextCount);
    const nextTotal = recalculateTotalCount(nextBrands);

    const nextState: HitungBawangEngineState = {
        ...state,
        status: 'active',
        brands: nextBrands,
        totalCount: nextTotal,
        pendingJumpTarget: null,
    };

    let speechText = '';
    let shouldSpeak = true;
    let soundCue: EngineSoundCue = 'command';

    if (delta < 0) {
        speechText = `Dikurangi ${numberToIndonesianWords(Math.abs(delta))}, ${state.activeBrand} sekarang ${numberToIndonesianWords(nextCount)}. Lanjut ${numberToIndonesianWords(nextCount + 1)}.`;
        soundCue = 'command';
    } else if (type === 'batch_add' && delta > 1) {
        speechText = `Masuk ${numberToIndonesianWords(delta)}, ${state.activeBrand} sekarang ${numberToIndonesianWords(nextCount)}. Lanjut ${numberToIndonesianWords(nextCount + 1)}.`;
        soundCue = nextCount % 5 === 0 ? 'milestone' : 'tick';
    } else {
        const isMilestone = nextCount > 0 && nextCount % 5 === 0;
        speechText = `${numberToIndonesianWords(nextCount)}!`;
        shouldSpeak =
            speechMode === 'every_number' ||
            (speechMode === 'errors_and_milestones' && isMilestone);
        soundCue = isMilestone ? 'milestone' : 'tick';
    }

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type,
        brandName: state.activeBrand,
        previousCount: prevCount,
        newCount: nextCount,
        spokenText: spokenText || (delta >= 0 ? `+${delta}` : `${delta}`),
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak,
        soundCue,
        commandType: type,
    };
}

export function applyUndoLastEvent(
    state: HitungBawangEngineState,
    recentEvents: HitungBawangEvent[] = [],
    spokenText: string = 'Undo'
): EngineActionResult {
    const targetBrand = state.activeBrand;
    const prevCount = getActiveBrandCount(state);

    // Find most recent mutating event for the active brand (or any latest mutating event)
    const mutatingTypes = new Set<HitungBawangLogType>(['count', 'batch_add', 'correction']);
    const lastMut = [...recentEvents]
        .reverse()
        .find((ev) => !ev.isError && mutatingTypes.has(ev.type) && (!targetBrand || ev.brandName.toLowerCase() === targetBrand.toLowerCase()));

    const brandToRevert = lastMut?.brandName || targetBrand;
    if (!brandToRevert) {
        return {
            nextState: state,
            event: null,
            speechText: 'Belum ada hitungan yang bisa dibatalkan.',
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    const currentForBrand =
        state.brands.find((b) => b.brandName.toLowerCase() === brandToRevert.toLowerCase())?.count ?? prevCount;
    const revertedTo = lastMut ? Math.max(0, lastMut.previousCount) : Math.max(0, currentForBrand - 1);

    const nextBrands = upsertBrandCount(state.brands, brandToRevert, revertedTo);
    const nextTotal = recalculateTotalCount(nextBrands);

    const nextState: HitungBawangEngineState = {
        ...state,
        brands: nextBrands,
        totalCount: nextTotal,
        pendingJumpTarget: null,
    };

    const speechText = `Dibatalkan. ${brandToRevert} kembali ke ${numberToIndonesianWords(revertedTo)}. Lanjut ${numberToIndonesianWords(revertedTo + 1)}.`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'undo',
        brandName: brandToRevert,
        previousCount: currentForBrand,
        newCount: revertedTo,
        spokenText,
        aiResponse: speechText,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak: true,
        soundCue: 'command',
        commandType: 'undo',
    };
}

/**
 * Evaluate a list of spoken numbers against expected sequential counting,
 * committing any valid prefix steps and returning an immediate corrective voice response
 * whenever a jump, duplicate, backward count, or absurd number occurs.
 */
export function applySequenceNumbers(
    state: HitungBawangEngineState,
    numbers: number[],
    spokenText: string,
    speechMode: HitungBawangSpeechMode = 'errors_and_milestones'
): EngineActionResult {
    if (numbers.length === 0) {
        return {
            nextState: state,
            event: null,
            speechText: '',
            shouldSpeak: false,
            soundCue: 'none',
            commandType: 'ignored',
        };
    }

    if (state.status !== 'active') {
        return {
            nextState: state,
            event: null,
            speechText: '',
            shouldSpeak: false,
            soundCue: 'none',
            commandType: 'ignored',
        };
    }

    if (!state.senderName) {
        const speechText = 'Pilih pengirim bawang dulu sebelum mulai menghitung!';
        return {
            nextState: state,
            event: {
                id: makeEventId(),
                timestamp: Date.now(),
                type: 'error_invalid',
                brandName: state.activeBrand || '-',
                previousCount: 0,
                newCount: 0,
                spokenText,
                aiResponse: speechText,
                isError: true,
            },
            speechText,
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    if (!state.activeBrand) {
        const speechText = 'Pilih atau sebutkan merek bawang dulu sebelum mulai menghitung!';
        return {
            nextState: state,
            event: {
                id: makeEventId(),
                timestamp: Date.now(),
                type: 'error_invalid',
                brandName: '-',
                previousCount: 0,
                newCount: 0,
                spokenText,
                aiResponse: speechText,
                isError: true,
            },
            speechText,
            shouldSpeak: true,
            soundCue: 'error',
            commandType: 'error_invalid',
        };
    }

    const startCount = getActiveBrandCount(state);
    let cur = startCount;
    let errorResult: {
        type: 'error_jump' | 'error_duplicate';
        badNum: number;
        speechText: string;
        pendingJump: number | null;
    } | null = null;

    for (const num of numbers) {
        if (num === cur + 1) {
            cur = num;
            continue;
        }

        if (num === cur) {
            errorResult = {
                type: 'error_duplicate',
                badNum: num,
                speechText: `Sebentar! Angka ${numberToIndonesianWords(num)} sudah tercatat. Sekarang lanjut ${numberToIndonesianWords(cur + 1)}!`,
                pendingJump: null,
            };
            break;
        }

        if (num < cur) {
            errorResult = {
                type: 'error_duplicate',
                badNum: num,
                speechText: `Salah hitung! Tadi sudah di ${numberToIndonesianWords(cur)}, bukan ${numberToIndonesianWords(num)}. Lanjut ke ${numberToIndonesianWords(cur + 1)}!`,
                pendingJump: null,
            };
            break;
        }

        // num > cur + 1 -> Skipped / jumped count!
        const gap = num - cur;
        if (gap <= 10) {
            errorResult = {
                type: 'error_jump',
                badNum: num,
                speechText: `Tunggu! Hitungan melompat dari ${numberToIndonesianWords(cur)} ke ${numberToIndonesianWords(num)}. Seharusnya ${numberToIndonesianWords(cur + 1)}! Ulangi ${numberToIndonesianWords(cur + 1)}, atau bilang tetap ${numberToIndonesianWords(num)}.`,
                pendingJump: num,
            };
        } else {
            errorResult = {
                type: 'error_jump',
                badNum: num,
                speechText: `Angka ${numberToIndonesianWords(num)} terlalu jauh dari ${numberToIndonesianWords(cur)}, tidak dicatat. Sekarang masih ${numberToIndonesianWords(cur)}, lanjut ${numberToIndonesianWords(cur + 1)}.`,
                pendingJump: null,
            };
        }
        break;
    }

    // Update valid prefix if any numbers matched before the error
    const nextBrands =
        cur !== startCount
            ? upsertBrandCount(state.brands, state.activeBrand, cur)
            : state.brands;
    const nextTotal = recalculateTotalCount(nextBrands);

    if (errorResult) {
        const nextState: HitungBawangEngineState = {
            ...state,
            brands: nextBrands,
            totalCount: nextTotal,
            pendingJumpTarget: errorResult.pendingJump,
        };
        const event: HitungBawangEvent = {
            id: makeEventId(),
            timestamp: Date.now(),
            type: errorResult.type,
            brandName: state.activeBrand,
            previousCount: startCount,
            newCount: cur,
            spokenText,
            aiResponse: errorResult.speechText,
            isError: true,
        };
        return {
            nextState,
            event,
            speechText: errorResult.speechText,
            shouldSpeak: true,
            soundCue: 'error',
            commandType: errorResult.type,
            needsConfirmJump: errorResult.pendingJump,
        };
    }

    // All numbers in this utterance were valid sequential counts
    const nextState: HitungBawangEngineState = {
        ...state,
        brands: nextBrands,
        totalCount: nextTotal,
        pendingJumpTarget: null,
    };

    const hitMilestone = Array.from({ length: cur - startCount }, (_, i) => startCount + i + 1).some(
        (val) => val > 0 && val % 5 === 0
    );
    const shouldSpeak =
        speechMode === 'every_number' ||
        (speechMode === 'errors_and_milestones' && hitMilestone);
    const speechText = `${numberToIndonesianWords(cur)}!`;

    const event: HitungBawangEvent = {
        id: makeEventId(),
        timestamp: Date.now(),
        type: 'count',
        brandName: state.activeBrand,
        previousCount: startCount,
        newCount: cur,
        spokenText,
        aiResponse: shouldSpeak ? speechText : `Tercatat ${cur}`,
    };

    return {
        nextState,
        event,
        speechText,
        shouldSpeak,
        soundCue: hitMilestone ? 'milestone' : 'tick',
        commandType: 'count',
    };
}

// ==========================================
// 4. MASTER NATURAL-LANGUAGE VOICE ROUTER
// ==========================================

export function processVoiceUtterance(
    state: HitungBawangEngineState,
    rawText: string,
    options: EngineContextOptions = {}
): EngineActionResult {
    const cleaned = String(rawText || '').trim();
    const lower = cleaned.toLowerCase();
    const speechMode = options.speechMode || 'errors_and_milestones';

    if (!cleaned) {
        return {
            nextState: state,
            event: null,
            speechText: '',
            shouldSpeak: false,
            soundCue: 'none',
            commandType: 'ignored',
        };
    }

    // 1. Query current count ("sekarang sudah hitungan ke berapa?", "total berapa?")
    if (
        /(sekarang\s+(sudah\s+)?(di\s+)?(hitungan|angka|nomor)?\s*(ke\s*)?berapa|sudah\s+(hitungan\s+)?(ke\s*)?berapa|hitungan\s+(ke\s*)?berapa|total(\s+semua)?\s+berapa|posisi\s+(sekarang|berapa)|cek\s+hitungan|sudah\s+dapat\s+berapa)/i.test(
            lower
        )
    ) {
        return applyQueryStatus(state, cleaned);
    }

    // 2. Close sender session ("tutup sesi", "selesai pengirim", "tutup hitungan")
    if (
        /^(tutup(\s+sesi|\s+hitungan|\s+pengirim)?|selesai(\s+sesi|\s+hitungan|\s+pengirim)|akhiri(\s+sesi|\s+hitungan)?|close\s+session)\b/i.test(
            lower
        ) ||
        /(tutup\s+(sesi|hitungan|pengirim)|selesai\s+(sesi|pengirim)|akhiri\s+(sesi|hitungan))/i.test(
            lower
        )
    ) {
        return applyCloseSession(state, cleaned);
    }

    // 3. Pause / Stop mid-way ("berhenti", "stop dulu", "pause", "jeda", "istirahat")
    if (
        /^(berhenti(\s+dulu|\s+sementara)?|stop(\s+dulu|\s+sementara|\s+hitung)?|pause|jeda(\s+dulu)?|tahan(\s+dulu)?|istirahat(\s+dulu)?)\b/i.test(
            lower
        )
    ) {
        return applyPauseSession(state, cleaned);
    }

    // 4. Resume session ("lanjut", "lanjutkan", "mulai lagi", "teruskan", "hitung lagi")
    if (
        /^(lanjut(kan)?(\s+sesi|\s+hitung(an)?)?|mulai\s+lagi|teruskan|hitung\s+lagi|buka\s+lagi(\s+sesi)?)\b/i.test(
            lower
        ) &&
        !/lanjut\s+(dari|ke)\s+\d+/i.test(lower)
    ) {
        return applyResumeSession(state, cleaned);
    }

    // 5. Select / switch sender ("pilih pengirim ...", "pengirim ...", "ganti pengirim ...")
    const senderMatch = lower.match(
        /(?:pilih\s+pengirim|ganti\s+pengirim|pindah\s+pengirim|pengirim(?:\s+baru)?(?:\s+nya)?)\s+(?:adalah\s+|yaitu\s+|ke\s+)?(.+)/i
    );
    if (senderMatch && senderMatch[1]) {
        // Guard against "pengirim ini selesai"
        const targetRaw = cleaned.slice(cleaned.length - senderMatch[1].length).trim();
        if (targetRaw && !/^(ini|sekarang|berapa|total|selesai|tutup)$/i.test(targetRaw)) {
            const matched = matchKnownSender(targetRaw, options.knownClients);
            if (matched.senderName) {
                const isSwitchingNonEmpty =
                    Boolean(state.senderName) &&
                    state.senderName.toLowerCase() !== matched.senderName.toLowerCase() &&
                    state.totalCount > 0 &&
                    state.status !== 'completed';

                if (isSwitchingNonEmpty) {
                    const speechText = `Pengirim baru ${matched.senderName} dipilih, sesi ${state.senderName} disimpan.`;
                    return {
                        nextState: state,
                        event: null,
                        speechText,
                        shouldSpeak: true,
                        soundCue: 'command',
                        commandType: 'select_sender',
                        senderSwitchRequested: {
                            senderName: matched.senderName,
                            senderId: matched.senderId,
                        },
                    };
                }

                const nextState: HitungBawangEngineState = {
                    senderName: matched.senderName,
                    senderId: matched.senderId,
                    activeBrand: state.activeBrand,
                    brands: state.senderName === matched.senderName ? state.brands : [],
                    totalCount:
                        state.senderName === matched.senderName ? state.totalCount : 0,
                    status: 'active',
                    pendingJumpTarget: null,
                };
                const speechText = state.activeBrand
                    ? `Pengirim ${matched.senderName} dipilih, merek ${state.activeBrand}. Siap hitung, mulai satu.`
                    : `Pengirim ${matched.senderName} dipilih. Sekarang sebutkan merek bawangnya.`;

                return {
                    nextState,
                    event: {
                        id: makeEventId(),
                        timestamp: Date.now(),
                        type: 'select_sender',
                        brandName: state.activeBrand || '-',
                        previousCount: state.totalCount,
                        newCount: nextState.totalCount,
                        spokenText: cleaned,
                        aiResponse: speechText,
                    },
                    speechText,
                    shouldSpeak: true,
                    soundCue: 'command',
                    commandType: 'select_sender',
                };
            }
        }
    }

    // 6. Select / Switch brand mid-way ("ganti merek ...", "pilih merek ...", "pindah ke ...", "merek ...")
    const brandMatch = lower.match(
        /(?:pilih\s+merek|ganti\s+merek|pindah\s+merek|ubah\s+merek|pakai\s+merek|sekarang\s+merek|merek(?:\s+bawang)?)\s+(?:ke\s+|jadi\s+|nya\s+)?(.+)/i
    );
    if (brandMatch && brandMatch[1]) {
        const rawBrandArg = cleaned.slice(cleaned.length - brandMatch[1].length).trim();
        if (rawBrandArg && !/^(apa|berapa|sekarang)$/i.test(rawBrandArg)) {
            return applySelectBrand(state, rawBrandArg, options.knownBrands, cleaned);
        }
    }

    // While paused or completed, ignore counting / corrections unless resumed first
    if (state.status !== 'active') {
        return {
            nextState: state,
            event: null,
            speechText: '',
            shouldSpeak: false,
            soundCue: 'none',
            commandType: 'ignored',
        };
    }

    // 7. Undo / Ralat / Batal last action
    if (/^(undo|batal(kan)?|ralat|hapus\s+terakhir|salah\s+tadi)\b/i.test(lower)) {
        return applyUndoLastEvent(state, options.recentEvents || [], cleaned);
    }

    // 8. Accept jump or exact count correction ("tetap 17", "benar 17", "koreksi jadi 15", "set 12", "ubah ke 8")
    if (/^(tetap|benar|betul|ya\s+tetap)$/i.test(lower) && state.pendingJumpTarget != null) {
        return applyExactCount(
            state,
            state.pendingJumpTarget,
            cleaned,
            'Baik, lompatan diterima.'
        );
    }
    if (
        /(?:tetap|koreksi(\s+jadi|\s+ke)?|ubah(\s+jadi|\s+ke)?|ganti(\s+jadi|\s+ke)?|set(\s+jadi|\s+ke)?|jadi|harus(?:nya)?|lanjut\s+dari|benar)\s+/i.test(
            lower
        )
    ) {
        const nums = extractIndonesianNumbers(lower);
        if (nums.length > 0) {
            return applyExactCount(state, nums[nums.length - 1], cleaned);
        }
    }

    // 9. Decrement ("kurang 1", "kurangi 2", "mundur 1", "minus 1")
    if (/^(kurang(i)?|mundur|minus|potong)\b/i.test(lower)) {
        const nums = extractIndonesianNumbers(lower);
        const dec = nums.length > 0 ? nums[0] : 1;
        return applyDeltaCount(state, -Math.max(1, dec), 'correction', cleaned, speechMode);
    }

    // 10. Explicit batch add ("tambah 5", "masuk 10", "tambahkan 3", "naik 5")
    if (/^(tambah(kan)?|masuk(kan)?|naik)\b/i.test(lower)) {
        const nums = extractIndonesianNumbers(lower);
        const inc = nums.length > 0 ? nums[0] : 1;
        if (inc > 200) {
            return {
                nextState: state,
                event: {
                    id: makeEventId(),
                    timestamp: Date.now(),
                    type: 'error_invalid',
                    brandName: state.activeBrand || '-',
                    previousCount: getActiveBrandCount(state),
                    newCount: getActiveBrandCount(state),
                    spokenText: cleaned,
                    aiResponse: `Tambahan ${numberToIndonesianWords(inc)} terlalu besar sekaligus. Ulangi dengan jumlah yang benar.`,
                    isError: true,
                },
                speechText: `Tambahan ${numberToIndonesianWords(inc)} terlalu besar sekaligus. Ulangi dengan jumlah yang benar.`,
                shouldSpeak: true,
                soundCue: 'error',
                commandType: 'error_invalid',
            };
        }
        return applyDeltaCount(
            state,
            inc,
            inc === 1 ? 'count' : 'batch_add',
            cleaned,
            speechMode
        );
    }

    // 11. Spoken numbers sequence counting & real-time error correction
    const nums = extractIndonesianNumbers(lower);
    if (nums.length > 0) {
        return applySequenceNumbers(state, nums, cleaned, speechMode);
    }

    // Ignore unrelated warehouse chatter so background talking doesn't disrupt work
    return {
        nextState: state,
        event: null,
        speechText: '',
        shouldSpeak: false,
        soundCue: 'none',
        commandType: 'ignored',
    };
}

export function formatWhatsAppHitungBawangRecap(session: {
    sessionCode?: string;
    senderName: string;
    brands: BawangBrandTally[];
    totalCount: number;
    status: HitungBawangStatus;
    updatedAt?: Date;
}): string {
    const statusLabel =
        session.status === 'completed'
            ? 'SELESAI / DITUTUP'
            : session.status === 'paused'
              ? 'DIHENTIKAN SEMENTARA (PAUSE)'
              : 'AKTIF';
    const timeStr = (session.updatedAt || new Date()).toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });

    const lines = [
        `🧅 *REKAP HITUNG BAWANG — CCE*`,
        ...(session.sessionCode ? [`• Kode Sesi: *${session.sessionCode}*`] : []),
        `• Pengirim: *${session.senderName || '-'}*`,
        `• Status: *${statusLabel}*`,
        `• Waktu Update: ${timeStr}`,
        ``,
        `📦 *Rincian Per Merek:*`,
    ];

    const nonZero = session.brands.filter((b) => b.count > 0);
    if (nonZero.length === 0) {
        lines.push(`- Belum ada karung tercatat`);
    } else {
        nonZero.forEach((b, idx) => {
            lines.push(`${idx + 1}. ${b.brandName}: *${b.count} karung*`);
        });
    }

    lines.push(``);
    lines.push(`🔢 *TOTAL KESELURUHAN: ${session.totalCount} KARUNG*`);
    return lines.join('\n');
}

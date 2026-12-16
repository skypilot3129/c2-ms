export type HitungBawangStatus = 'active' | 'paused' | 'completed';

export type HitungBawangVoiceEngine = 'local' | 'gemini_live';

export type HitungBawangSpeechMode = 'errors_and_milestones' | 'every_number' | 'errors_only';

export interface BawangBrandTally {
    brandName: string;
    count: number;
    updatedAt: number; // epoch ms
}

export type HitungBawangLogType =
    | 'count'
    | 'batch_add'
    | 'correction'
    | 'undo'
    | 'switch_brand'
    | 'select_sender'
    | 'query_status'
    | 'pause'
    | 'resume'
    | 'close'
    | 'error_jump'
    | 'error_duplicate'
    | 'error_invalid';

export interface HitungBawangEvent {
    id: string;
    timestamp: number; // epoch ms
    type: HitungBawangLogType;
    brandName: string;
    previousCount: number;
    newCount: number;
    spokenText: string;
    aiResponse: string;
    isError?: boolean;
}

export interface HitungBawangSession {
    id: string;
    sessionCode: string; // e.g., BWG-20261216-2305
    senderName: string;
    senderId?: string;
    activeBrand: string;
    brands: BawangBrandTally[];
    totalCount: number;
    status: HitungBawangStatus;
    events: HitungBawangEvent[];
    notes?: string;
    createdBy: string;
    createdByName: string;
    createdAt: Date;
    updatedAt: Date;
    closedAt?: Date | null;
}

export const DEFAULT_BAWANG_BRANDS: string[] = [
    'Bima Brebes',
    'Super Nganjuk',
    'Tajuk',
    'Batu Ijo',
    'Probolinggo',
    'Bauji',
    'Rubaru',
    'Bombay',
    'Bawang Putih',
];

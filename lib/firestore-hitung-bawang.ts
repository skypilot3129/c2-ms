import {
    collection,
    addDoc,
    updateDoc,
    deleteDoc,
    doc,
    onSnapshot,
    Timestamp,
    query,
} from 'firebase/firestore';
import { db } from './firebase';
import type {
    BawangBrandTally,
    HitungBawangEvent,
    HitungBawangSession,
    HitungBawangStatus,
} from '@/types/hitung-bawang';

const COLLECTION_NAME = 'hitung_bawang_sessions';
const CUSTOM_BRANDS_KEY = 'cce_hitung_bawang_custom_brands';

function toDateSafe(v: any): Date {
    if (!v) return new Date();
    if (typeof v?.toDate === 'function') return v.toDate();
    if (v instanceof Date) return v;
    const d = new Date(v);
    return isNaN(d.getTime()) ? new Date() : d;
}

function cleanBrands(raw: unknown): BawangBrandTally[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((item) => item && typeof item.brandName === 'string' && item.brandName.trim())
        .map((item) => ({
            brandName: String(item.brandName).trim(),
            count: Math.max(0, Number(item.count) || 0),
            updatedAt: Number(item.updatedAt) || Date.now(),
        }));
}

function cleanEvents(raw: unknown): HitungBawangEvent[] {
    if (!Array.isArray(raw)) return [];
    return raw.slice(-250).map((ev) => ({
        id: String(ev?.id || `ev_${Date.now()}`),
        timestamp: Number(ev?.timestamp) || Date.now(),
        type: ev?.type || 'count',
        brandName: String(ev?.brandName || '-'),
        previousCount: Number(ev?.previousCount) || 0,
        newCount: Number(ev?.newCount) || 0,
        spokenText: String(ev?.spokenText || ''),
        aiResponse: String(ev?.aiResponse || ''),
        ...(ev?.isError ? { isError: true } : {}),
    }));
}

export function generateSessionCode(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `BWG-${y}${m}${d}-${hh}${mm}`;
}

function docToSession(id: string, data: any): HitungBawangSession {
    return {
        id,
        sessionCode: String(data?.sessionCode || id),
        senderName: String(data?.senderName || ''),
        ...(data?.senderId ? { senderId: String(data.senderId) } : {}),
        activeBrand: String(data?.activeBrand || ''),
        brands: cleanBrands(data?.brands),
        totalCount: Math.max(0, Number(data?.totalCount) || 0),
        status: (data?.status as HitungBawangStatus) || 'active',
        events: cleanEvents(data?.events),
        ...(data?.notes ? { notes: String(data.notes) } : {}),
        createdBy: String(data?.createdBy || ''),
        createdByName: String(data?.createdByName || 'Petugas'),
        createdAt: toDateSafe(data?.createdAt),
        updatedAt: toDateSafe(data?.updatedAt),
        closedAt: data?.closedAt ? toDateSafe(data.closedAt) : null,
    };
}

export function subscribeToHitungBawangSessions(
    callback: (sessions: HitungBawangSession[]) => void
): () => void {
    const q = query(collection(db, COLLECTION_NAME));
    return onSnapshot(
        q,
        (snapshot) => {
            const list = snapshot.docs
                .map((d) => docToSession(d.id, d.data()))
                .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
            callback(list);
        },
        (error) => {
            console.error('Error subscribing hitung_bawang_sessions:', error);
        }
    );
}

export async function createHitungBawangSession(input: {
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
}): Promise<{ id: string; sessionCode: string }> {
    const now = Timestamp.now();
    const sessionCode = generateSessionCode();
    const payload: Record<string, unknown> = {
        sessionCode,
        senderName: input.senderName.trim(),
        ...(input.senderId ? { senderId: input.senderId } : {}),
        activeBrand: input.activeBrand.trim(),
        brands: cleanBrands(input.brands),
        totalCount: Math.max(0, Math.round(input.totalCount || 0)),
        status: input.status,
        events: cleanEvents(input.events),
        ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
        createdBy: input.createdBy,
        createdByName: input.createdByName || 'Petugas',
        createdAt: now,
        updatedAt: now,
        ...(input.status === 'completed' ? { closedAt: now } : {}),
    };

    const ref = await addDoc(collection(db, COLLECTION_NAME), payload);
    return { id: ref.id, sessionCode };
}

export async function updateHitungBawangSession(
    id: string,
    updates: {
        senderName?: string;
        senderId?: string;
        activeBrand?: string;
        brands?: BawangBrandTally[];
        totalCount?: number;
        status?: HitungBawangStatus;
        events?: HitungBawangEvent[];
        notes?: string;
    }
): Promise<void> {
    const now = Timestamp.now();
    const payload: Record<string, unknown> = {
        updatedAt: now,
    };
    if (updates.senderName !== undefined) payload.senderName = updates.senderName.trim();
    if (updates.senderId !== undefined && updates.senderId) payload.senderId = updates.senderId;
    if (updates.activeBrand !== undefined) payload.activeBrand = updates.activeBrand.trim();
    if (updates.brands !== undefined) payload.brands = cleanBrands(updates.brands);
    if (updates.totalCount !== undefined) payload.totalCount = Math.max(0, Math.round(updates.totalCount));
    if (updates.status !== undefined) {
        payload.status = updates.status;
        if (updates.status === 'completed') {
            payload.closedAt = now;
        } else if (updates.status === 'active') {
            payload.closedAt = null;
        }
    }
    if (updates.events !== undefined) payload.events = cleanEvents(updates.events);
    if (updates.notes !== undefined) payload.notes = updates.notes.trim();

    await updateDoc(doc(db, COLLECTION_NAME, id), payload);
}

export async function deleteHitungBawangSession(id: string): Promise<void> {
    await deleteDoc(doc(db, COLLECTION_NAME, id));
}

export function loadCustomBawangBrands(): string[] {
    if (typeof window === 'undefined') return [];
    try {
        const raw = window.localStorage.getItem(CUSTOM_BRANDS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((s) => typeof s === 'string' && s.trim()) : [];
    } catch {
        return [];
    }
}

export function saveCustomBawangBrand(brandName: string): string[] {
    const clean = brandName.trim();
    const existing = loadCustomBawangBrands();
    if (!clean) return existing;
    if (existing.some((b) => b.toLowerCase() === clean.toLowerCase())) return existing;
    const next = [...existing, clean];
    if (typeof window !== 'undefined') {
        try {
            window.localStorage.setItem(CUSTOM_BRANDS_KEY, JSON.stringify(next));
        } catch {
            // ignore storage quota error
        }
    }
    return next;
}

import { NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { adminAuth } from '@/lib/firebase-admin';

const ALLOWED_LIVE_MODELS = new Set([
    'gemini-4-live',
    'gemini-2.5-flash-native-audio-latest',
    'gemini-3.8-live',
]);

export async function POST(request: Request) {
    try {
        const authHeader = request.headers.get('authorization') || '';
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!token) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        await adminAuth.verifyIdToken(token);

        const apiKey = process.env.GEMINI_API_KEY?.trim();
        if (!apiKey) {
            return NextResponse.json(
                { error: 'GEMINI_API_KEY belum terkonfigurasi di server.' },
                { status: 500 }
            );
        }

        const body = await request.json().catch(() => ({}));
        const requestedModel = String(body?.model || 'gemini-4-live').trim();
        const model = ALLOWED_LIVE_MODELS.has(requestedModel)
            ? requestedModel
            : 'gemini-4-live';

        const ai = new GoogleGenAI({
            apiKey,
            httpOptions: { apiVersion: 'v1alpha' },
        });

        const expireTime = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        const newSessionExpireTime = new Date(Date.now() + 2 * 60 * 1000).toISOString();

        const authToken = await ai.authTokens.create({
            config: {
                uses: 2,
                expireTime,
                newSessionExpireTime,
            },
        });

        if (!authToken?.name) {
            return NextResponse.json(
                { error: 'Gagal membuat ephemeral token Gemini Live.' },
                { status: 502 }
            );
        }

        return NextResponse.json({
            token: authToken.name,
            model,
            apiVersion: 'v1alpha',
        });
    } catch (error: any) {
        console.error('[Hitung Bawang] Live token error:', error);
        const isAuthErr = String(error?.code || '').startsWith('auth/');
        return NextResponse.json(
            { error: error?.message || 'Gagal menyiapkan sesi Gemini Live.' },
            { status: isAuthErr ? 401 : 500 }
        );
    }
}

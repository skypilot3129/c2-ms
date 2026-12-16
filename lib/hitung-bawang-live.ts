'use client';

import { GoogleGenAI, Modality, Type, type FunctionDeclaration, type LiveServerMessage } from '@google/genai';

export type GeminiLiveConnectionState =
    | 'disconnected'
    | 'connecting'
    | 'connected'
    | 'error';

export interface HitungBawangLiveCallbacks {
    onStateChange?: (state: GeminiLiveConnectionState, detail?: string) => void;
    onMicLevel?: (level: number) => void;
    onUserTranscript?: (text: string) => void;
    onModelTranscript?: (text: string) => void;
    onToolCall: (name: string, args: Record<string, any>) => Promise<Record<string, unknown>> | Record<string, unknown>;
    onFallbackRecommended?: (reason: string) => void;
}

const LIVE_TOOL_DECLARATIONS: FunctionDeclaration[] = [
    {
        name: 'select_sender',
        description: 'Pilih atau ganti nama pengirim bawang (supplier/client).',
        parameters: {
            type: Type.OBJECT,
            properties: {
                senderName: { type: Type.STRING, description: 'Nama pengirim bawang yang disebut petugas.' },
            },
            required: ['senderName'],
        },
    },
    {
        name: 'select_or_switch_brand',
        description: 'Pilih atau ganti merek bawang yang sedang dihitung (misal Bima Brebes, Super Nganjuk, Tajuk, Batu Ijo). Hitungan merek lama otomatis tersimpan.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                brandName: { type: Type.STRING, description: 'Nama merek bawang.' },
            },
            required: ['brandName'],
        },
    },
    {
        name: 'record_spoken_numbers',
        description: 'Catat angka hitungan karung bawang yang baru diucapkan kuli secara berurutan, tambah borongan ("masuk lima"), atau set angka langsung. Wajib dipanggil setiap kali mendengar angka hitungan.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                numbers: {
                    type: Type.ARRAY,
                    items: { type: Type.NUMBER },
                    description: 'Daftar angka yang diucapkan user secara urut (contoh: [12] atau [13, 14, 15]).',
                },
                mode: {
                    type: Type.STRING,
                    description: '"sequence" untuk hitungan urut karung (default), "batch_add" jika bilang tambah/masuk N, atau "set_exact" jika koreksi jadi angka N.',
                },
            },
            required: ['numbers'],
        },
    },
    {
        name: 'correct_count',
        description: 'Koreksi hitungan saat ini: undo/batal, kurangi N, set ke angka exact N, atau terima lompatan angka.',
        parameters: {
            type: Type.OBJECT,
            properties: {
                action: {
                    type: Type.STRING,
                    description: '"undo", "decrement", "set_exact", atau "accept_jump".',
                },
                value: {
                    type: Type.NUMBER,
                    description: 'Angka pengurangan (untuk decrement) atau angka tujuan (untuk set_exact).',
                },
            },
            required: ['action'],
        },
    },
    {
        name: 'get_current_count',
        description: 'Cek dan jawab sekarang sudah hitungan ke berapa untuk merek aktif maupun total pengirim.',
        parameters: {
            type: Type.OBJECT,
            properties: {},
        },
    },
    {
        name: 'pause_counting',
        description: 'Hentikan / pause hitungan sementara di tengah jalan (istirahat / jeda).',
        parameters: {
            type: Type.OBJECT,
            properties: {},
        },
    },
    {
        name: 'resume_counting',
        description: 'Lanjutkan kembali sesi hitungan yang sebelumnya di-stop / di-pause / ditutup.',
        parameters: {
            type: Type.OBJECT,
            properties: {},
        },
    },
    {
        name: 'close_sender_session',
        description: 'Tutup sesi hitungan pengirim dan simpan rekap total semua merek.',
        parameters: {
            type: Type.OBJECT,
            properties: {},
        },
    },
];

function float32ToInt16Base64(input: Float32Array, inputSampleRate: number, targetRate: number = 16000): { base64: string; rms: number } {
    let sumSq = 0;
    for (let i = 0; i < input.length; i++) {
        sumSq += input[i] * input[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, input.length));

    let samples: Float32Array;
    if (inputSampleRate === targetRate) {
        samples = input;
    } else {
        const ratio = inputSampleRate / targetRate;
        const newLength = Math.max(1, Math.round(input.length / ratio));
        samples = new Float32Array(newLength);
        for (let i = 0; i < newLength; i++) {
            const idx = Math.min(input.length - 1, Math.floor(i * ratio));
            samples[i] = input[idx];
        }
    }

    const int16 = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]));
        int16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }

    const bytes = new Uint8Array(int16.buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, Array.from(sub));
    }
    return { base64: btoa(binary), rms };
}

function base64PcmToFloat32(base64: string): Float32Array {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    const view = new DataView(bytes.buffer);
    const sampleCount = Math.floor(bytes.byteLength / 2);
    const out = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
        out[i] = view.getInt16(i * 2, true) / 32768;
    }
    return out;
}

function buildLiveSystemInstruction(contextSummary: string): string {
    return `Anda adalah *Asisten Suara Hitung Bawang* resmi untuk gudang *Cahaya Cargo Express (CCE)*.
Anda beroperasi **100% AUDIO REAL-TIME HANDS-FREE** menemani kuli/checker saat pemuatan karung bawang.

ATURAN WAJIB:
1. Selalu panggil TOOL yang sesuai setiap kali mendengar:
   - Nama pengirim -> \`select_sender\`
   - Nama merek bawang / ganti merek -> \`select_or_switch_brand\`
   - Angka hitungan ("satu", "dua", "lima belas", "21 22", "tambah lima") -> \`record_spoken_numbers\`
   - Pertanyaan posisi hitungan ("sekarang berapa?", "total berapa?") -> \`get_current_count\`
   - Perintah berhenti sementara ("stop", "berhenti", "pause") -> \`pause_counting\`
   - Perintah lanjut ("lanjut", "teruskan") -> \`resume_counting\`
   - Perintah tutup sesi pengirim ("tutup sesi", "selesai pengirim") -> \`close_sender_session\`
   - Perintah koreksi/ralat ("undo", "kurang 1", "koreksi jadi X", "tetap X") -> \`correct_count\`
2. DILARANG mengarang atau menebak angka! Selalu ikuti hasil yang dikembalikan tool.
3. KOREKSI SUARA REAL-TIME:
   - Jika tool mengembalikan error (\`error_jump\`, \`error_duplicate\`, \`error_invalid\`), SEGERA tegur dengan suara tegas, jelas, dan singkat persis seperti pesan koreksi dari tool (mis. *"Tunggu! Hitungan melompat dari enam ke sembilan, seharusnya tujuh!"*).
   - Jika hitungan normal dan bukan kelipatan 5, cukup bunyi singkat / diam atau konfirmasi sangat pendek (1 kata angka) agar tidak mengganggu ritme kuli. Pada kelipatan 5 atau perubahan status, ucapkan konfirmasi singkat dan jelas.
4. Abaikan obrolan gudang yang tidak berhubungan dengan angka, merek, pengirim, atau kontrol sesi.

KONTEKS SESI SAAT INI:
${contextSummary}`;
}

export class HitungBawangLiveClient {
    private session: any = null;
    private inputAudioCtx: AudioContext | null = null;
    private outputAudioCtx: AudioContext | null = null;
    private mediaStream: MediaStream | null = null;
    private scriptProcessor: ScriptProcessorNode | null = null;
    private micSource: MediaStreamAudioSourceNode | null = null;
    private activeAudioSources: AudioBufferSourceNode[] = [];
    private nextPlayTime: number = 0;
    private closedManually: boolean = false;
    private callbacks: HitungBawangLiveCallbacks;

    constructor(callbacks: HitungBawangLiveCallbacks) {
        this.callbacks = callbacks;
    }

    async connect(params: {
        idToken: string;
        model?: string;
        contextSummary: string;
    }): Promise<void> {
        this.closedManually = false;
        this.callbacks.onStateChange?.('connecting', 'Meminta izin mikrofon & token Gemini Live...');

        // 1. Request microphone first
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error('Browser tidak mendukung akses mikrofon (getUserMedia).');
        }
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
            },
            video: false,
        });

        // 2. Fetch ephemeral token from server
        const tokRes = await fetch('/api/hitung-bawang/live-token', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${params.idToken}`,
            },
            body: JSON.stringify({ model: params.model || 'gemini-4-live' }),
        });
        const tokData = await tokRes.json().catch(() => ({}));
        if (!tokRes.ok || !tokData?.token) {
            this.cleanupMedia();
            throw new Error(tokData?.error || 'Gagal mendapatkan token Gemini Live.');
        }

        // 3. Open Gemini Live Audio WebSocket
        const ai = new GoogleGenAI({
            apiKey: tokData.token,
            httpOptions: { apiVersion: tokData.apiVersion || 'v1alpha' },
        });

        this.outputAudioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({
            sampleRate: 24000,
        });
        this.nextPlayTime = this.outputAudioCtx.currentTime;

        const sessionPromise = ai.live.connect({
            model: tokData.model || 'gemini-4-live',
            config: {
                responseModalities: [Modality.AUDIO],
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: { voiceName: 'Kore' },
                    },
                },
                systemInstruction: buildLiveSystemInstruction(params.contextSummary),
                tools: [{ functionDeclarations: LIVE_TOOL_DECLARATIONS }],
            },
            callbacks: {
                onopen: () => {
                    this.callbacks.onStateChange?.('connected', `Terhubung ke ${tokData.model || 'gemini-4-live'}`);
                },
                onmessage: (msg: LiveServerMessage) => {
                    void this.handleServerMessage(msg);
                },
                onerror: (err: any) => {
                    const msg = String(err?.message || err?.error || 'Koneksi Gemini Live bermasalah');
                    this.callbacks.onStateChange?.('error', msg);
                },
                onclose: (ev: CloseEvent) => {
                    const reason = String(ev?.reason || '');
                    const code = Number(ev?.code) || 0;
                    const isCreditOrQuota =
                        code === 1011 ||
                        /credit|quota|prepayment|billing|exhausted|depleted/i.test(reason);

                    if (!this.closedManually) {
                        this.cleanupMedia();
                        this.session = null;
                        if (isCreditOrQuota) {
                            const friendly =
                                'Kredit/kuota Gemini Live API habis atau tidak mencukupi. Otomatis dialihkan ke Mode Lokal Real-Time.';
                            this.callbacks.onStateChange?.('error', friendly);
                            this.callbacks.onFallbackRecommended?.(friendly);
                        } else {
                            this.callbacks.onStateChange?.(
                                'disconnected',
                                reason || `Koneksi Gemini Live terputus (${code})`
                            );
                        }
                    }
                },
            },
        });

        this.session = await sessionPromise;
        this.startMicStreaming();
    }

    private startMicStreaming() {
        if (!this.mediaStream || !this.session) return;
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        this.inputAudioCtx = new AudioCtx({ sampleRate: 16000 });
        this.micSource = this.inputAudioCtx.createMediaStreamSource(this.mediaStream);
        // ScriptProcessorNode provides broad compatibility on mobile Android/iOS & desktop Chrome
        this.scriptProcessor = this.inputAudioCtx.createScriptProcessor(2048, 1, 1);

        this.scriptProcessor.onaudioprocess = (ev: AudioProcessingEvent) => {
            if (!this.session || this.closedManually) return;
            const channelData = ev.inputBuffer.getChannelData(0);
            const { base64, rms } = float32ToInt16Base64(
                channelData,
                this.inputAudioCtx?.sampleRate || 16000,
                16000
            );
            this.callbacks.onMicLevel?.(Math.min(1, rms * 6));
            try {
                this.session.sendRealtimeInput({
                    audio: {
                        data: base64,
                        mimeType: 'audio/pcm;rate=16000',
                    },
                });
            } catch {
                // ignore transient send while closing
            }
        };

        this.micSource.connect(this.scriptProcessor);
        this.scriptProcessor.connect(this.inputAudioCtx.destination);
    }

    private stopPlaybackQueue() {
        for (const src of this.activeAudioSources) {
            try {
                src.stop();
                src.disconnect();
            } catch {
                // ignore already stopped
            }
        }
        this.activeAudioSources = [];
        if (this.outputAudioCtx) {
            this.nextPlayTime = this.outputAudioCtx.currentTime;
        }
    }

    private playPcmChunk(base64Pcm: string) {
        if (!this.outputAudioCtx) return;
        if (this.outputAudioCtx.state === 'suspended') {
            void this.outputAudioCtx.resume();
        }
        const float32 = base64PcmToFloat32(base64Pcm);
        if (float32.length === 0) return;

        const audioBuf = this.outputAudioCtx.createBuffer(1, float32.length, 24000);
        audioBuf.getChannelData(0).set(float32);

        const source = this.outputAudioCtx.createBufferSource();
        source.buffer = audioBuf;
        source.connect(this.outputAudioCtx.destination);

        const now = this.outputAudioCtx.currentTime;
        const startTime = Math.max(now + 0.01, this.nextPlayTime);
        source.start(startTime);
        this.nextPlayTime = startTime + audioBuf.duration;

        this.activeAudioSources.push(source);
        source.onended = () => {
            this.activeAudioSources = this.activeAudioSources.filter((s) => s !== source);
        };
    }

    private async handleServerMessage(msg: LiveServerMessage) {
        const sc: any = msg.serverContent;
        if (sc) {
            if (sc.interrupted) {
                this.stopPlaybackQueue();
            }
            if (sc.inputTranscription?.text) {
                this.callbacks.onUserTranscript?.(String(sc.inputTranscription.text));
            }
            if (sc.outputTranscription?.text) {
                this.callbacks.onModelTranscript?.(String(sc.outputTranscription.text));
            }
            const parts = sc.modelTurn?.parts;
            if (Array.isArray(parts)) {
                for (const part of parts) {
                    const inline = part?.inlineData;
                    if (inline?.data && String(inline.mimeType || '').includes('audio/pcm')) {
                        this.playPcmChunk(String(inline.data));
                    }
                }
            }
        }

        const calls = msg.toolCall?.functionCalls;
        if (Array.isArray(calls) && calls.length > 0 && this.session) {
            const functionResponses: Array<{
                id?: string;
                name: string;
                response: Record<string, unknown>;
            }> = [];

            for (const call of calls) {
                const fnName = String(call.name || '');
                const fnArgs = (call.args || {}) as Record<string, any>;
                try {
                    const result = await this.callbacks.onToolCall(fnName, fnArgs);
                    functionResponses.push({
                        ...(call.id ? { id: call.id } : {}),
                        name: fnName,
                        response: result,
                    });
                } catch (err: any) {
                    functionResponses.push({
                        ...(call.id ? { id: call.id } : {}),
                        name: fnName,
                        response: { ok: false, error: err?.message || 'Tool execution error' },
                    });
                }
            }

            try {
                this.session.sendToolResponse({ functionResponses });
            } catch {
                // ignore if closing
            }
        }
    }

    sendTextHint(text: string) {
        if (!this.session || !text.trim()) return;
        try {
            this.session.sendClientContent({
                turns: [{ role: 'user', parts: [{ text: text.trim() }] }],
                turnComplete: true,
            });
        } catch {
            // ignore
        }
    }

    private cleanupMedia() {
        this.stopPlaybackQueue();
        if (this.scriptProcessor) {
            try {
                this.scriptProcessor.disconnect();
            } catch {}
            this.scriptProcessor = null;
        }
        if (this.micSource) {
            try {
                this.micSource.disconnect();
            } catch {}
            this.micSource = null;
        }
        if (this.inputAudioCtx) {
            try {
                void this.inputAudioCtx.close();
            } catch {}
            this.inputAudioCtx = null;
        }
        if (this.outputAudioCtx) {
            try {
                void this.outputAudioCtx.close();
            } catch {}
            this.outputAudioCtx = null;
        }
        if (this.mediaStream) {
            for (const track of this.mediaStream.getTracks()) {
                try {
                    track.stop();
                } catch {}
            }
            this.mediaStream = null;
        }
        this.callbacks.onMicLevel?.(0);
    }

    disconnect() {
        this.closedManually = true;
        if (this.session) {
            try {
                this.session.close();
            } catch {}
            this.session = null;
        }
        this.cleanupMedia();
        this.callbacks.onStateChange?.('disconnected');
    }
}

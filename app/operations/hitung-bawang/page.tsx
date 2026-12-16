'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import ProtectedRoute from '@/components/ProtectedRoute';
import { useAuth } from '@/context/AuthContext';
import { subscribeToClients } from '@/lib/firestore';
import type { Client } from '@/types/client';
import {
    DEFAULT_BAWANG_BRANDS,
    type HitungBawangEvent,
    type HitungBawangSession,
    type HitungBawangSpeechMode,
    type HitungBawangVoiceEngine,
} from '@/types/hitung-bawang';
import {
    applyCloseSession,
    applyDeltaCount,
    applyExactCount,
    applyPauseSession,
    applyQueryStatus,
    applyResumeSession,
    applySelectBrand,
    applySequenceNumbers,
    applyUndoLastEvent,
    formatWhatsAppHitungBawangRecap,
    getActiveBrandCount,
    matchKnownSender,
    numberToIndonesianWords,
    processVoiceUtterance,
    type EngineActionResult,
    type EngineSoundCue,
    type HitungBawangEngineState,
} from '@/lib/hitung-bawang-engine';
import {
    createHitungBawangSession,
    deleteHitungBawangSession,
    loadCustomBawangBrands,
    saveCustomBawangBrand,
    subscribeToHitungBawangSessions,
    updateHitungBawangSession,
} from '@/lib/firestore-hitung-bawang';
import { HitungBawangLiveClient, type GeminiLiveConnectionState } from '@/lib/hitung-bawang-live';
import {
    AlertTriangle,
    ArrowLeft,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Clock,
    Copy,
    HelpCircle,
    History,
    Mic,
    MicOff,
    Minus,
    Pause,
    Play,
    Plus,
    Radio,
    RotateCcw,
    Search,
    Send,
    Sparkles,
    Square,
    Trash2,
    UserCheck,
    Volume2,
    VolumeX,
    Check,
} from 'lucide-react';

const INITIAL_ENGINE_STATE: HitungBawangEngineState = {
    senderName: '',
    senderId: undefined,
    activeBrand: '',
    brands: [],
    totalCount: 0,
    status: 'active',
    pendingJumpTarget: null,
};

export default function HitungBawangPage() {
    const { user, employee } = useAuth();
    const actorName = employee?.fullName || user?.displayName || user?.email || 'Petugas Gudang';

    // Data sources
    const [clients, setClients] = useState<Client[]>([]);
    const [sessions, setSessions] = useState<HitungBawangSession[]>([]);
    const [customBrands, setCustomBrands] = useState<string[]>([]);

    // Active counting session state
    const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
    const [activeSessionCode, setActiveSessionCode] = useState<string>('');
    const [engineState, setEngineState] = useState<HitungBawangEngineState>(INITIAL_ENGINE_STATE);
    const [events, setEvents] = useState<HitungBawangEvent[]>([]);
    const [sessionNotes, setSessionNotes] = useState('');

    // Voice Engine & UI State
    const [voiceEngine, setVoiceEngine] = useState<HitungBawangVoiceEngine>('local');
    const [speechMode, setSpeechMode] = useState<HitungBawangSpeechMode>('errors_and_milestones');
    const [audioMuted, setAudioMuted] = useState(false);
    const [handsFreeActive, setHandsFreeActive] = useState(false);
    const [liveConnState, setLiveConnState] = useState<GeminiLiveConnectionState>('disconnected');
    const [liveConnDetail, setLiveConnDetail] = useState('');
    const [micLevel, setMicLevel] = useState(0);
    const [interimTranscript, setInterimTranscript] = useState('');
    const [lastHeardText, setLastHeardText] = useState('');
    const [lastAiReply, setLastAiReply] = useState(
        'Pilih Pengirim & Merek Bawang, lalu tekan Mulai AI Voice Real-Time.'
    );
    const [lastIsError, setLastIsError] = useState(false);
    const [bannerWarning, setBannerWarning] = useState<string | null>(null);

    // Input helpers
    const [senderSearch, setSenderSearch] = useState('');
    const [customSenderInput, setCustomSenderInput] = useState('');
    const [newBrandInput, setNewBrandInput] = useState('');
    const [manualCmdInput, setManualCmdInput] = useState('');
    const [historySearch, setHistorySearch] = useState('');
    const [historyFilter, setHistoryFilter] = useState<'all' | 'active' | 'paused' | 'completed'>('all');
    const [showGuide, setShowGuide] = useState(false);
    const [copiedId, setCopiedId] = useState<string | null>(null);

    // Mutable refs so real-time voice callbacks never read stale React state
    const engineStateRef = useRef<HitungBawangEngineState>(engineState);
    const eventsRef = useRef<HitungBawangEvent[]>(events);
    const activeSessionIdRef = useRef<string | null>(activeSessionId);
    const activeSessionCodeRef = useRef<string>(activeSessionCode);
    const clientsRef = useRef<Client[]>(clients);
    const allBrandsRef = useRef<string[]>(DEFAULT_BAWANG_BRANDS);
    const speechModeRef = useRef<HitungBawangSpeechMode>(speechMode);
    const audioMutedRef = useRef<boolean>(audioMuted);
    const handsFreeActiveRef = useRef<boolean>(handsFreeActive);
    const voiceEngineRef = useRef<HitungBawangVoiceEngine>(voiceEngine);
    const sessionNotesRef = useRef<string>(sessionNotes);

    engineStateRef.current = engineState;
    eventsRef.current = events;
    activeSessionIdRef.current = activeSessionId;
    activeSessionCodeRef.current = activeSessionCode;
    clientsRef.current = clients;
    speechModeRef.current = speechMode;
    audioMutedRef.current = audioMuted;
    handsFreeActiveRef.current = handsFreeActive;
    voiceEngineRef.current = voiceEngine;
    sessionNotesRef.current = sessionNotes;

    const allBrands = useMemo(() => {
        const merged = [...DEFAULT_BAWANG_BRANDS];
        for (const cb of customBrands) {
            if (!merged.some((b) => b.toLowerCase() === cb.toLowerCase())) {
                merged.push(cb);
            }
        }
        for (const b of engineState.brands) {
            if (!merged.some((m) => m.toLowerCase() === b.brandName.toLowerCase())) {
                merged.push(b.brandName);
            }
        }
        return merged;
    }, [customBrands, engineState.brands]);
    allBrandsRef.current = allBrands;

    // Web Speech + Web Audio + Live refs
    const recognitionRef = useRef<any>(null);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const liveClientRef = useRef<HitungBawangLiveClient | null>(null);
    const isSpeakingRef = useRef<boolean>(false);
    const speechCooldownUntilRef = useRef<number>(0);
    const restartTimerRef = useRef<any>(null);
    const persistInFlightRef = useRef<Promise<void>>(Promise.resolve());
    const wakeLockRef = useRef<any>(null);

    // Load clients, sessions, and saved custom brands
    useEffect(() => {
        setCustomBrands(loadCustomBawangBrands());
        const unsubClients = subscribeToClients((list) => setClients(list));
        const unsubSessions = subscribeToHitungBawangSessions((list) => setSessions(list));
        return () => {
            unsubClients();
            unsubSessions();
        };
    }, []);

    // Screen Wake Lock while hands-free counting is active
    useEffect(() => {
        const manageWakeLock = async () => {
            const nav = navigator as any;
            if (!nav?.wakeLock?.request) return;
            if (handsFreeActive && !wakeLockRef.current) {
                try {
                    wakeLockRef.current = await nav.wakeLock.request('screen');
                } catch {
                    // ignore unsupported or battery saver rejection
                }
            } else if (!handsFreeActive && wakeLockRef.current) {
                try {
                    await wakeLockRef.current.release();
                } catch {}
                wakeLockRef.current = null;
            }
        };
        void manageWakeLock();
    }, [handsFreeActive]);

    // Cleanup on unmount
    useEffect(() => {
        return () => {
            handsFreeActiveRef.current = false;
            if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
            if (recognitionRef.current) {
                try {
                    recognitionRef.current.abort();
                } catch {}
            }
            if (liveClientRef.current) {
                liveClientRef.current.disconnect();
            }
            if (wakeLockRef.current) {
                try {
                    void wakeLockRef.current.release();
                } catch {}
            }
            if (typeof window !== 'undefined' && window.speechSynthesis) {
                try {
                    window.speechSynthesis.cancel();
                } catch {}
            }
        };
    }, []);

    // ==========================================
    // AUDIO CUES & SPEECH SYNTHESIS (ANTI-ECHO)
    // ==========================================

    const playTone = (cue: EngineSoundCue) => {
        if (audioMutedRef.current || cue === 'none' || typeof window === 'undefined') return;
        try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            if (!audioCtxRef.current) {
                audioCtxRef.current = new AudioCtx();
            }
            const ctx = audioCtxRef.current;
            if (ctx.state === 'suspended') {
                void ctx.resume();
            }

            const playBeep = (freq: number, startOffset: number, dur: number, type: OscillatorType = 'sine', gainVal = 0.25) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = type;
                osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
                gain.gain.setValueAtTime(gainVal, ctx.currentTime + startOffset);
                gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + dur);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(ctx.currentTime + startOffset);
                osc.stop(ctx.currentTime + startOffset + dur + 0.02);
            };

            if (cue === 'tick') {
                playBeep(880, 0, 0.09, 'sine', 0.2);
            } else if (cue === 'milestone') {
                playBeep(880, 0, 0.09, 'triangle', 0.28);
                playBeep(1175, 0.1, 0.14, 'triangle', 0.3);
            } else if (cue === 'error') {
                playBeep(260, 0, 0.15, 'sawtooth', 0.3);
                playBeep(210, 0.17, 0.22, 'sawtooth', 0.32);
            } else if (cue === 'command') {
                playBeep(660, 0, 0.08, 'sine', 0.2);
            } else if (cue === 'close') {
                playBeep(659, 0, 0.1, 'triangle', 0.22);
                playBeep(784, 0.11, 0.1, 'triangle', 0.24);
                playBeep(1046, 0.22, 0.18, 'triangle', 0.28);
            }
        } catch {
            // ignore audio context errors
        }
    };

    const speakIndonesian = (text: string) => {
        if (audioMutedRef.current || !text.trim() || typeof window === 'undefined' || !window.speechSynthesis) {
            return;
        }
        try {
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = 'id-ID';
            utter.rate = 1.08;
            utter.pitch = 1.0;

            const voices = window.speechSynthesis.getVoices();
            const idVoice = voices.find((v) => v.lang.toLowerCase().startsWith('id'));
            if (idVoice) utter.voice = idVoice;

            utter.onstart = () => {
                isSpeakingRef.current = true;
            };
            utter.onend = () => {
                isSpeakingRef.current = false;
                speechCooldownUntilRef.current = Date.now() + 480;
            };
            utter.onerror = () => {
                isSpeakingRef.current = false;
                speechCooldownUntilRef.current = Date.now() + 300;
            };

            isSpeakingRef.current = true;
            window.speechSynthesis.speak(utter);
            // Failsafe release after 9s in case mobile browser misses onend
            setTimeout(() => {
                if (isSpeakingRef.current) {
                    isSpeakingRef.current = false;
                    speechCooldownUntilRef.current = Date.now() + 350;
                }
            }, 9000);
        } catch {
            isSpeakingRef.current = false;
        }
    };

    // ==========================================
    // FIRESTORE QUEUED PERSISTENCE
    // ==========================================

    const queuePersistState = (
        nextState: HitungBawangEngineState,
        nextEvents: HitungBawangEvent[],
        overrideSessionId?: string | null
    ) => {
        if (!user || !nextState.senderName) return;

        persistInFlightRef.current = persistInFlightRef.current
            .then(async () => {
                const targetId =
                    overrideSessionId !== undefined ? overrideSessionId : activeSessionIdRef.current;

                if (targetId) {
                    await updateHitungBawangSession(targetId, {
                        senderName: nextState.senderName,
                        senderId: nextState.senderId,
                        activeBrand: nextState.activeBrand,
                        brands: nextState.brands,
                        totalCount: nextState.totalCount,
                        status: nextState.status,
                        events: nextEvents,
                        notes: sessionNotesRef.current,
                    });
                } else if (nextState.totalCount > 0 || nextState.brands.length > 0 || nextState.status !== 'active') {
                    const created = await createHitungBawangSession({
                        senderName: nextState.senderName,
                        senderId: nextState.senderId,
                        activeBrand: nextState.activeBrand,
                        brands: nextState.brands,
                        totalCount: nextState.totalCount,
                        status: nextState.status,
                        events: nextEvents,
                        notes: sessionNotesRef.current,
                        createdBy: user.uid,
                        createdByName: actorName,
                    });
                    activeSessionIdRef.current = created.id;
                    activeSessionCodeRef.current = created.sessionCode;
                    setActiveSessionId(created.id);
                    setActiveSessionCode(created.sessionCode);
                }
            })
            .catch((err) => {
                console.error('[Hitung Bawang] Firestore persist error:', err);
            });
    };

    // ==========================================
    // CENTRAL ENGINE RESULT COMMITTER
    // ==========================================

    const commitEngineResult = (
        res: EngineActionResult,
        opts: { spokenLabel?: string; suppressTts?: boolean } = {}
    ) => {
        // Handle voice-triggered switch to another sender cleanly without losing previous sender's data
        if (res.senderSwitchRequested) {
            const oldState = engineStateRef.current;
            const pausedOld: HitungBawangEngineState = { ...oldState, status: 'paused', pendingJumpTarget: null };
            queuePersistState(pausedOld, eventsRef.current);

            activeSessionIdRef.current = null;
            activeSessionCodeRef.current = '';
            setActiveSessionId(null);
            setActiveSessionCode('');

            const freshState: HitungBawangEngineState = {
                senderName: res.senderSwitchRequested.senderName,
                senderId: res.senderSwitchRequested.senderId,
                activeBrand: '',
                brands: [],
                totalCount: 0,
                status: 'active',
                pendingJumpTarget: null,
            };
            const switchEv: HitungBawangEvent = {
                id: `ev_${Date.now()}_sw`,
                timestamp: Date.now(),
                type: 'select_sender',
                brandName: '-',
                previousCount: 0,
                newCount: 0,
                spokenText: opts.spokenLabel || res.senderSwitchRequested.senderName,
                aiResponse: res.speechText,
            };
            engineStateRef.current = freshState;
            eventsRef.current = [switchEv];
            setEngineState(freshState);
            setEvents([switchEv]);
            setLastAiReply(res.speechText);
            setLastIsError(false);
            playTone('command');
            if (!opts.suppressTts) speakIndonesian(res.speechText);
            queuePersistState(freshState, [switchEv], null);
            return;
        }

        if (res.commandType === 'ignored') return;

        engineStateRef.current = res.nextState;
        setEngineState(res.nextState);

        let updatedEvents = eventsRef.current;
        if (res.event) {
            updatedEvents = [...eventsRef.current, res.event].slice(-250);
            eventsRef.current = updatedEvents;
            setEvents(updatedEvents);
        }

        if (res.speechText) {
            setLastAiReply(res.speechText);
            setLastIsError(
                res.commandType === 'error_jump' ||
                    res.commandType === 'error_duplicate' ||
                    res.commandType === 'error_invalid'
            );
        } else {
            const curBrandCnt = getActiveBrandCount(res.nextState);
            setLastAiReply(
                `${res.nextState.activeBrand}: ${curBrandCnt} karung (${numberToIndonesianWords(curBrandCnt)})`
            );
            setLastIsError(false);
        }

        if (opts.spokenLabel) {
            setLastHeardText(opts.spokenLabel);
        }

        playTone(res.soundCue);
        if (!opts.suppressTts && res.shouldSpeak && res.speechText) {
            speakIndonesian(res.speechText);
        }

        queuePersistState(res.nextState, updatedEvents);
    };

    const handleLocalTranscript = (spoken: string) => {
        const trimmed = spoken.trim();
        if (!trimmed) return;
        setLastHeardText(trimmed);

        const res = processVoiceUtterance(engineStateRef.current, trimmed, {
            knownClients: clientsRef.current,
            knownBrands: allBrandsRef.current,
            speechMode: speechModeRef.current,
            recentEvents: eventsRef.current,
        });
        commitEngineResult(res, { spokenLabel: trimmed, suppressTts: false });
    };

    // ==========================================
    // GEMINI LIVE TOOL DISPATCHER
    // ==========================================

    const handleGeminiLiveToolCall = async (
        fnName: string,
        fnArgs: Record<string, any>
    ): Promise<Record<string, unknown>> => {
        const cur = engineStateRef.current;
        let res: EngineActionResult;

        switch (fnName) {
            case 'select_sender': {
                const rawName = String(fnArgs.senderName || '').trim();
                const matched = matchKnownSender(rawName, clientsRef.current);
                if (!matched.senderName) {
                    return { ok: false, error: 'Nama pengirim kosong.' };
                }
                const isSwitchNonEmpty =
                    Boolean(cur.senderName) &&
                    cur.senderName.toLowerCase() !== matched.senderName.toLowerCase() &&
                    cur.totalCount > 0 &&
                    cur.status !== 'completed';
                res = {
                    nextState: {
                        senderName: matched.senderName,
                        senderId: matched.senderId,
                        activeBrand: cur.activeBrand,
                        brands: [],
                        totalCount: 0,
                        status: 'active',
                        pendingJumpTarget: null,
                    },
                    event: {
                        id: `ev_${Date.now()}_sel`,
                        timestamp: Date.now(),
                        type: 'select_sender',
                        brandName: cur.activeBrand || '-',
                        previousCount: cur.totalCount,
                        newCount: 0,
                        spokenText: `Pilih pengirim ${rawName}`,
                        aiResponse: `Pengirim ${matched.senderName} dipilih.`,
                    },
                    speechText: cur.activeBrand
                        ? `Pengirim ${matched.senderName} dipilih, merek ${cur.activeBrand}. Siap hitung satu.`
                        : `Pengirim ${matched.senderName} dipilih. Sebutkan merek bawangnya.`,
                    shouldSpeak: false,
                    soundCue: 'command',
                    commandType: 'select_sender',
                    ...(isSwitchNonEmpty
                        ? {
                              senderSwitchRequested: {
                                  senderName: matched.senderName,
                                  senderId: matched.senderId,
                              },
                          }
                        : {}),
                };
                break;
            }
            case 'select_or_switch_brand': {
                const rawBrand = String(fnArgs.brandName || '').trim();
                res = applySelectBrand(cur, rawBrand, allBrandsRef.current, `Merek ${rawBrand}`);
                if (!DEFAULT_BAWANG_BRANDS.some((b) => b.toLowerCase() === res.nextState.activeBrand.toLowerCase())) {
                    setCustomBrands(saveCustomBawangBrand(res.nextState.activeBrand));
                }
                break;
            }
            case 'record_spoken_numbers': {
                const rawNums: number[] = Array.isArray(fnArgs.numbers)
                    ? fnArgs.numbers.map((n: any) => Math.round(Number(n))).filter((n: number) => !isNaN(n))
                    : [];
                const mode = String(fnArgs.mode || 'sequence').toLowerCase();
                if (rawNums.length === 0) {
                    return { ok: false, error: 'Tidak ada angka yang terbaca.' };
                }
                if (mode === 'batch_add') {
                    res = applyDeltaCount(cur, rawNums[0], 'batch_add', `Tambah ${rawNums[0]}`, speechModeRef.current);
                } else if (mode === 'set_exact') {
                    res = applyExactCount(cur, rawNums[rawNums.length - 1], `Set ${rawNums[rawNums.length - 1]}`);
                } else {
                    res = applySequenceNumbers(cur, rawNums, rawNums.join(', '), speechModeRef.current);
                }
                break;
            }
            case 'correct_count': {
                const action = String(fnArgs.action || '').toLowerCase();
                const val = Number(fnArgs.value);
                if (action === 'undo') {
                    res = applyUndoLastEvent(cur, eventsRef.current, 'Undo');
                } else if (action === 'decrement') {
                    res = applyDeltaCount(
                        cur,
                        -Math.max(1, isNaN(val) ? 1 : val),
                        'correction',
                        `Kurangi ${isNaN(val) ? 1 : val}`,
                        speechModeRef.current
                    );
                } else if (action === 'accept_jump' && cur.pendingJumpTarget != null) {
                    res = applyExactCount(cur, cur.pendingJumpTarget, `Tetap ${cur.pendingJumpTarget}`, 'Lompatan diterima.');
                } else if (action === 'set_exact' && !isNaN(val)) {
                    res = applyExactCount(cur, val, `Koreksi jadi ${val}`);
                } else {
                    return { ok: false, error: 'Aksi koreksi tidak valid atau angka kosong.' };
                }
                break;
            }
            case 'get_current_count':
                res = applyQueryStatus(cur, 'Sekarang hitungan ke berapa?');
                break;
            case 'pause_counting':
                res = applyPauseSession(cur, 'Berhenti sementara');
                break;
            case 'resume_counting':
                res = applyResumeSession(cur, 'Lanjutkan hitungan');
                break;
            case 'close_sender_session':
                res = applyCloseSession(cur, 'Tutup sesi pengirim');
                break;
            default:
                return { ok: false, error: `Tool ${fnName} tidak dikenal.` };
        }

        // Gemini Live generates its own native audio voice response, so suppress local TTS
        commitEngineResult(res, { suppressTts: true });

        return {
            ok: !res.commandType.startsWith('error_'),
            commandType: res.commandType,
            senderName: res.nextState.senderName,
            activeBrand: res.nextState.activeBrand,
            activeBrandCount: getActiveBrandCount(res.nextState),
            totalCount: res.nextState.totalCount,
            status: res.nextState.status,
            shouldSpeakResponse: res.shouldSpeak,
            messageForKuli: res.speechText,
            nextExpectedNumber: getActiveBrandCount(res.nextState) + 1,
        };
    };

    // ==========================================
    // LOCAL SPEECH RECOGNITION & LIVE CONTROLLER
    // ==========================================

    const startLocalSpeechLoop = () => {
        if (typeof window === 'undefined') return;
        const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (!SpeechRec) {
            setBannerWarning('Browser ini tidak mendukung Web Speech API. Gunakan Google Chrome / Edge, atau ketik perintah di kolom teks.');
            setHandsFreeActive(false);
            handsFreeActiveRef.current = false;
            return;
        }

        if (recognitionRef.current) {
            try {
                recognitionRef.current.abort();
            } catch {}
        }

        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'id-ID';

        let lastFinalIdx = -1;

        rec.onstart = () => {
            lastFinalIdx = -1;
            setMicLevel(0.35);
        };

        rec.onresult = (event: any) => {
            // Echo guard: do not capture AI speaker output
            if (isSpeakingRef.current || Date.now() < speechCooldownUntilRef.current) {
                return;
            }

            let interim = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];
                const transcript = String(result[0]?.transcript || '').trim();
                if (!transcript) continue;
                if (result.isFinal) {
                    if (i > lastFinalIdx) {
                        lastFinalIdx = i;
                        setInterimTranscript('');
                        handleLocalTranscript(transcript);
                    }
                } else {
                    interim += `${transcript} `;
                }
            }
            setInterimTranscript(interim.trim());
        };

        rec.onerror = (event: any) => {
            const errCode = String(event?.error || '');
            if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
                setBannerWarning('Izin mikrofon ditolak browser. Aktifkan izin mikrofon di pengaturan browser.');
                setHandsFreeActive(false);
                handsFreeActiveRef.current = false;
                setMicLevel(0);
            }
        };

        rec.onend = () => {
            setInterimTranscript('');
            if (handsFreeActiveRef.current && voiceEngineRef.current === 'local') {
                if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
                restartTimerRef.current = setTimeout(() => {
                    if (handsFreeActiveRef.current && voiceEngineRef.current === 'local') {
                        try {
                            lastFinalIdx = -1;
                            rec.start();
                        } catch {
                            startLocalSpeechLoop();
                        }
                    }
                }, 180);
            } else {
                setMicLevel(0);
            }
        };

        recognitionRef.current = rec;
        try {
            rec.start();
        } catch (err) {
            console.error('[Hitung Bawang] Start SpeechRecognition error:', err);
        }
    };

    const stopAllVoiceEngines = () => {
        handsFreeActiveRef.current = false;
        setHandsFreeActive(false);
        setMicLevel(0);
        setInterimTranscript('');
        if (restartTimerRef.current) {
            clearTimeout(restartTimerRef.current);
            restartTimerRef.current = null;
        }
        if (recognitionRef.current) {
            try {
                recognitionRef.current.abort();
            } catch {}
            recognitionRef.current = null;
        }
        if (liveClientRef.current) {
            liveClientRef.current.disconnect();
            liveClientRef.current = null;
        }
        setLiveConnState('disconnected');
        setLiveConnDetail('');
    };

    const startGeminiLiveVoice = async () => {
        if (!user) return;
        const token = await user.getIdToken();
        const client = new HitungBawangLiveClient({
            onStateChange: (st, detail) => {
                setLiveConnState(st);
                if (detail) setLiveConnDetail(detail);
            },
            onMicLevel: (lvl) => setMicLevel(lvl),
            onUserTranscript: (txt) => setLastHeardText(txt),
            onModelTranscript: (txt) => {
                if (txt.trim()) setLastAiReply(txt);
            },
            onToolCall: handleGeminiLiveToolCall,
            onFallbackRecommended: (reason) => {
                setBannerWarning(reason);
                setVoiceEngine('local');
                voiceEngineRef.current = 'local';
                if (handsFreeActiveRef.current) {
                    startLocalSpeechLoop();
                    speakIndonesian('Mode dialihkan ke AI suara lokal, silakan lanjutkan hitungan.');
                }
            },
        });
        liveClientRef.current = client;

        const s = engineStateRef.current;
        const summary = `Pengirim: ${s.senderName || 'Belum dipilih'} | Merek Aktif: ${
            s.activeBrand || 'Belum dipilih'
        } | Hitungan Merek Aktif: ${getActiveBrandCount(s)} | Total Pengirim: ${s.totalCount} | Status: ${s.status}`;

        await client.connect({
            idToken: token,
            model: 'gemini-4-live',
            contextSummary: summary,
        });
    };

    const toggleHandsFree = async () => {
        setBannerWarning(null);
        if (handsFreeActive) {
            stopAllVoiceEngines();
            return;
        }

        // Prime AudioContext on direct user gesture for reliable warehouse chime playback
        try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
            if (audioCtxRef.current.state === 'suspended') {
                await audioCtxRef.current.resume();
            }
        } catch {}

        handsFreeActiveRef.current = true;
        setHandsFreeActive(true);

        if (voiceEngine === 'gemini_live') {
            try {
                await startGeminiLiveVoice();
            } catch (err: any) {
                const msg = err?.message || 'Gagal membuka Gemini Live AI Audio.';
                setBannerWarning(`${msg} Beralih ke Mode Lokal Real-Time.`);
                setVoiceEngine('local');
                voiceEngineRef.current = 'local';
                startLocalSpeechLoop();
            }
        } else {
            startLocalSpeechLoop();
            const cur = engineStateRef.current;
            if (!cur.senderName) {
                speakIndonesian('AI Hitung Bawang siap. Sebutkan atau pilih nama pengirim terlebih dahulu.');
            } else if (!cur.activeBrand) {
                speakIndonesian(`Pengirim ${cur.senderName}. Pilih merek bawang untuk mulai menghitung.`);
            } else {
                const cnt = getActiveBrandCount(cur);
                speakIndonesian(
                    `Siap hitung ${cur.activeBrand} untuk ${cur.senderName}, posisi ${numberToIndonesianWords(cnt)}. Silakan ${numberToIndonesianWords(cnt + 1)}.`
                );
            }
        }
    };

    const handleSwitchVoiceEngine = async (nextEngine: HitungBawangVoiceEngine) => {
        if (nextEngine === voiceEngine) return;
        const wasRunning = handsFreeActive;
        stopAllVoiceEngines();
        setVoiceEngine(nextEngine);
        voiceEngineRef.current = nextEngine;

        if (wasRunning) {
            handsFreeActiveRef.current = true;
            setHandsFreeActive(true);
            if (nextEngine === 'gemini_live') {
                try {
                    await startGeminiLiveVoice();
                } catch (err: any) {
                    setBannerWarning(`${err?.message || 'Gemini Live gagal.'} Kembali ke Mode Lokal.`);
                    setVoiceEngine('local');
                    voiceEngineRef.current = 'local';
                    startLocalSpeechLoop();
                }
            } else {
                startLocalSpeechLoop();
            }
        }
    };

    // ==========================================
    // MANUAL & UI ACTION HANDLERS
    // ==========================================

    const handlePickSender = (senderName: string, senderId?: string) => {
        const clean = senderName.trim();
        if (!clean) return;

        // Auto-save existing non-empty sender session before starting another sender
        const cur = engineStateRef.current;
        if (cur.senderName && cur.senderName.toLowerCase() !== clean.toLowerCase() && cur.totalCount > 0 && cur.status !== 'completed') {
            queuePersistState({ ...cur, status: 'paused', pendingJumpTarget: null }, eventsRef.current);
        }

        activeSessionIdRef.current = null;
        activeSessionCodeRef.current = '';
        setActiveSessionId(null);
        setActiveSessionCode('');

        const nextState: HitungBawangEngineState = {
            senderName: clean,
            senderId,
            activeBrand: cur.activeBrand,
            brands: [],
            totalCount: 0,
            status: 'active',
            pendingJumpTarget: null,
        };
        const msg = nextState.activeBrand
            ? `Pengirim ${clean} dipilih, merek ${nextState.activeBrand}. Mulai dari satu.`
            : `Pengirim ${clean} dipilih. Sekarang pilih merek bawangnya.`;

        const ev: HitungBawangEvent = {
            id: `ev_${Date.now()}_sender`,
            timestamp: Date.now(),
            type: 'select_sender',
            brandName: nextState.activeBrand || '-',
            previousCount: 0,
            newCount: 0,
            spokenText: `Pilih pengirim ${clean}`,
            aiResponse: msg,
        };

        engineStateRef.current = nextState;
        eventsRef.current = [ev];
        setEngineState(nextState);
        setEvents([ev]);
        setCustomSenderInput('');
        setLastAiReply(msg);
        setLastIsError(false);
        playTone('command');
        if (handsFreeActiveRef.current && voiceEngineRef.current === 'local') speakIndonesian(msg);
    };

    const handlePickBrand = (brandName: string) => {
        const res = applySelectBrand(engineStateRef.current, brandName, allBrandsRef.current, `Pilih merek ${brandName}`);
        commitEngineResult(res, { suppressTts: !handsFreeActiveRef.current || voiceEngineRef.current === 'gemini_live' });
    };

    const handleAddCustomBrand = (e: React.FormEvent) => {
        e.preventDefault();
        const clean = newBrandInput.trim();
        if (!clean) return;
        const updated = saveCustomBawangBrand(clean);
        setCustomBrands(updated);
        setNewBrandInput('');
        handlePickBrand(clean);
    };

    const handleResumeSavedSession = async (sess: HitungBawangSession) => {
        // Pause current unsaved or active session if switching
        if (activeSessionIdRef.current && activeSessionIdRef.current !== sess.id && engineStateRef.current.status === 'active') {
            queuePersistState({ ...engineStateRef.current, status: 'paused' }, eventsRef.current);
        }

        activeSessionIdRef.current = sess.id;
        activeSessionCodeRef.current = sess.sessionCode;
        setActiveSessionId(sess.id);
        setActiveSessionCode(sess.sessionCode);
        setSessionNotes(sess.notes || '');

        const resumedBrand = sess.activeBrand || sess.brands[0]?.brandName || '';
        const baseState: HitungBawangEngineState = {
            senderName: sess.senderName,
            senderId: sess.senderId,
            activeBrand: resumedBrand,
            brands: sess.brands.map((b) => ({ ...b })),
            totalCount: sess.totalCount,
            status: sess.status,
            pendingJumpTarget: null,
        };

        const res = applyResumeSession(baseState, `Lanjutkan sesi ${sess.sessionCode}`);
        engineStateRef.current = res.nextState;
        const nextEvs = [...(sess.events || []), ...(res.event ? [res.event] : [])].slice(-250);
        eventsRef.current = nextEvs;

        setEngineState(res.nextState);
        setEvents(nextEvs);
        setLastAiReply(res.speechText);
        setLastIsError(false);
        playTone('command');
        speakIndonesian(res.speechText);

        await updateHitungBawangSession(sess.id, {
            status: 'active',
            activeBrand: resumedBrand,
            events: nextEvs,
        });
    };

    const handleCopyWaRecap = async (sess: {
        id: string;
        sessionCode?: string;
        senderName: string;
        brands: HitungBawangSession['brands'];
        totalCount: number;
        status: HitungBawangSession['status'];
        updatedAt?: Date;
    }) => {
        const text = formatWhatsAppHitungBawangRecap(sess);
        try {
            await navigator.clipboard.writeText(text);
            setCopiedId(sess.id);
            setTimeout(() => setCopiedId(null), 2200);
        } catch {
            alert(text);
        }
    };

    const filteredClients = useMemo(() => {
        const q = senderSearch.trim().toLowerCase();
        if (!q) return clients;
        return clients.filter(
            (c) => c.name.toLowerCase().includes(q) || (c.city || '').toLowerCase().includes(q)
        );
    }, [clients, senderSearch]);

    const filteredHistory = useMemo(() => {
        const q = historySearch.trim().toLowerCase();
        return sessions.filter((s) => {
            if (historyFilter !== 'all' && s.status !== historyFilter) return false;
            if (!q) return true;
            return (
                s.senderName.toLowerCase().includes(q) ||
                s.sessionCode.toLowerCase().includes(q) ||
                s.brands.some((b) => b.brandName.toLowerCase().includes(q))
            );
        });
    }, [sessions, historySearch, historyFilter]);

    const activeBrandCount = getActiveBrandCount(engineState);

    return (
        <ProtectedRoute>
            <div className="min-h-screen bg-slate-950 text-white pb-16">
                {/* ── HEADER BAR ── */}
                <header className="bg-slate-900/95 backdrop-blur-md border-b border-slate-800 sticky top-0 z-30">
                    <div className="max-w-6xl mx-auto px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                            <Link
                                href="/"
                                className="p-2 bg-slate-800 hover:bg-slate-700 rounded-xl text-slate-300 transition-colors"
                                title="Kembali ke Home"
                            >
                                <ArrowLeft size={18} />
                            </Link>
                            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-amber-500 flex items-center justify-center shadow-lg shadow-rose-500/20">
                                <Mic size={20} className="text-white" />
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <h1 className="text-lg font-black tracking-tight text-white">
                                        HITUNG BAWANG — AI VOICE
                                    </h1>
                                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                        AUDIO ONLY • HANDS-FREE
                                    </span>
                                </div>
                                <p className="text-xs text-slate-400">
                                    Hitung otomatis via suara, koreksi kesalahan real-time, multi-merek &amp; multi-sesi pengirim
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {/* Voice Engine Selector */}
                            <div className="inline-flex rounded-xl bg-slate-800 p-1 border border-slate-700 text-xs">
                                <button
                                    type="button"
                                    onClick={() => handleSwitchVoiceEngine('local')}
                                    className={`px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer ${
                                        voiceEngine === 'local'
                                            ? 'bg-emerald-600 text-white shadow'
                                            : 'text-slate-300 hover:text-white'
                                    }`}
                                >
                                    Mode Lokal Real-Time
                                </button>
                                <button
                                    type="button"
                                    onClick={() => handleSwitchVoiceEngine('gemini_live')}
                                    className={`px-3 py-1.5 rounded-lg font-bold flex items-center gap-1 transition-all cursor-pointer ${
                                        voiceEngine === 'gemini_live'
                                            ? 'bg-indigo-600 text-white shadow'
                                            : 'text-slate-300 hover:text-white'
                                    }`}
                                >
                                    <Sparkles size={13} /> Gemini Live AI
                                </button>
                            </div>

                            <select
                                value={speechMode}
                                onChange={(e) => setSpeechMode(e.target.value as HitungBawangSpeechMode)}
                                className="bg-slate-800 border border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-200 outline-none"
                                title="Frekuensi suara AI membalas hitungan"
                            >
                                <option value="errors_and_milestones">Suara: Koreksi + Kelipatan 5</option>
                                <option value="every_number">Suara: Sebut Tiap Angka</option>
                                <option value="errors_only">Suara: Koreksi &amp; Perintah Saja</option>
                            </select>

                            <button
                                type="button"
                                onClick={() => setAudioMuted(!audioMuted)}
                                className={`p-2 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                                    audioMuted
                                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                                        : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                                }`}
                                title={audioMuted ? 'Suara Asisten Dimatikan' : 'Suara Asisten Aktif'}
                            >
                                {audioMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                            </button>
                        </div>
                    </div>
                </header>

                <main className="max-w-6xl mx-auto px-4 pt-5 space-y-6">
                    {bannerWarning && (
                        <div className="bg-amber-500/15 border border-amber-500/40 text-amber-200 px-4 py-3 rounded-2xl text-xs font-semibold flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5">
                                <AlertTriangle size={16} className="text-amber-400 shrink-0" />
                                <span>{bannerWarning}</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setBannerWarning(null)}
                                className="text-amber-300 hover:text-white font-bold px-2"
                            >
                                Tutup
                            </button>
                        </div>
                    )}

                    {/* ── 1. PILIH PENGIRIM & MEREK BAWANG ── */}
                    <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        {/* Pengirim Bawang */}
                        <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3">
                            <div className="flex items-center justify-between">
                                <h2 className="text-xs font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                                    <UserCheck size={14} className="text-emerald-400" /> 1. Pilih Pengirim Bawang
                                </h2>
                                {activeSessionCode && (
                                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                        {activeSessionCode}
                                    </span>
                                )}
                            </div>

                            <div className="relative">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                                <input
                                    type="text"
                                    placeholder="Cari pengirim dari database client..."
                                    value={senderSearch}
                                    onChange={(e) => setSenderSearch(e.target.value)}
                                    className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-500"
                                />
                            </div>

                            <select
                                value={engineState.senderName}
                                onChange={(e) => {
                                    const picked = clients.find((c) => c.name === e.target.value);
                                    if (e.target.value) handlePickSender(e.target.value, picked?.id);
                                }}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-sm font-bold text-white outline-none focus:border-emerald-500"
                            >
                                <option value="">-- Pilih Pengirim Bawang --</option>
                                {engineState.senderName &&
                                    !clients.some((c) => c.name === engineState.senderName) && (
                                        <option value={engineState.senderName}>
                                            {engineState.senderName} (Kustom)
                                        </option>
                                    )}
                                {filteredClients.map((c) => (
                                    <option key={c.id} value={c.name}>
                                        {c.name}
                                        {c.city ? ` (${c.city})` : ''}
                                    </option>
                                ))}
                            </select>

                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    if (customSenderInput.trim()) handlePickSender(customSenderInput);
                                }}
                                className="flex gap-2"
                            >
                                <input
                                    type="text"
                                    placeholder="Atau ketik pengirim baru / manual..."
                                    value={customSenderInput}
                                    onChange={(e) => setCustomSenderInput(e.target.value)}
                                    className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-500"
                                />
                                <button
                                    type="submit"
                                    disabled={!customSenderInput.trim()}
                                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded-xl text-xs font-extrabold cursor-pointer"
                                >
                                    Pakai
                                </button>
                            </form>
                        </div>

                        {/* Merek Bawang */}
                        <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3">
                            <div className="flex items-center justify-between">
                                <h2 className="text-xs font-black uppercase tracking-wider text-slate-400">
                                    2. Pilih / Ganti Merek Bawang (Bisa Ganti Tengah Jalan)
                                </h2>
                                <span className="text-[11px] font-bold text-amber-300">
                                    Aktif: {engineState.activeBrand || '-'}
                                </span>
                            </div>

                            <div className="flex flex-wrap gap-2">
                                {allBrands.map((brand) => {
                                    const isCurrent =
                                        engineState.activeBrand.toLowerCase() === brand.toLowerCase();
                                    const tally = engineState.brands.find(
                                        (b) => b.brandName.toLowerCase() === brand.toLowerCase()
                                    );
                                    const cnt = tally?.count || 0;
                                    return (
                                        <button
                                            key={brand}
                                            type="button"
                                            onClick={() => handlePickBrand(brand)}
                                            className={`px-3.5 py-2 rounded-2xl text-xs font-extrabold border transition-all flex items-center gap-2 cursor-pointer active:scale-95 ${
                                                isCurrent
                                                    ? 'bg-gradient-to-r from-rose-500 to-amber-500 border-amber-300 text-slate-950 shadow-lg shadow-amber-500/20'
                                                    : cnt > 0
                                                      ? 'bg-slate-800 border-emerald-500/50 text-emerald-200 hover:border-emerald-400'
                                                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-600'
                                            }`}
                                        >
                                            <span>{brand}</span>
                                            {cnt > 0 && (
                                                <span
                                                    className={`px-1.5 py-0.5 rounded-full font-mono text-[10px] ${
                                                        isCurrent
                                                            ? 'bg-slate-950 text-amber-300'
                                                            : 'bg-emerald-500/20 text-emerald-300'
                                                    }`}
                                                >
                                                    {cnt}
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>

                            <form onSubmit={handleAddCustomBrand} className="flex gap-2 pt-1">
                                <input
                                    type="text"
                                    placeholder="+ Tambah merek bawang kustom (mis. Lokananta, Super Palu)..."
                                    value={newBrandInput}
                                    onChange={(e) => setNewBrandInput(e.target.value)}
                                    className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-amber-500"
                                />
                                <button
                                    type="submit"
                                    disabled={!newBrandInput.trim()}
                                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 rounded-xl text-xs font-black cursor-pointer"
                                >
                                    + Tambah Merek
                                </button>
                            </form>
                        </div>
                    </section>

                    {/* ── 2. STAGE HITUNGAN SUARA REAL-TIME HERO ── */}
                    <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 md:p-7 shadow-2xl space-y-5">
                        {/* Status Row */}
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2.5">
                                {engineState.status === 'active' ? (
                                    <span
                                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black uppercase ${
                                            handsFreeActive
                                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 animate-pulse'
                                                : 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                                        }`}
                                    >
                                        <Radio size={13} />
                                        {handsFreeActive ? 'AI MENDENGARKAN REAL-TIME' : 'SESI AKTIF (SIAP)'}
                                    </span>
                                ) : engineState.status === 'paused' ? (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
                                        <Pause size={13} /> DIHENTIKAN SEMENTARA (PAUSED)
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black uppercase bg-slate-700 text-slate-200 border border-slate-600">
                                        <CheckCircle2 size={13} /> SESI DITUTUP ({activeSessionCode || 'TERSIMPAN'})
                                    </span>
                                )}

                                {voiceEngine === 'gemini_live' && handsFreeActive && (
                                    <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-500/40 text-indigo-200">
                                        Live: {liveConnState} {liveConnDetail ? `(${liveConnDetail})` : ''}
                                    </span>
                                )}
                            </div>

                            <div className="text-right">
                                <span className="text-xs text-slate-400 font-semibold">Total Pengirim: </span>
                                <span className="text-lg font-black font-mono text-emerald-400">
                                    {engineState.totalCount} Karung
                                </span>
                            </div>
                        </div>

                        {/* Center Counter & Giant Hands-Free Button */}
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
                            <div className="md:col-span-7 bg-slate-950/90 border border-slate-800 rounded-3xl p-6 text-center space-y-2">
                                <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                                    {engineState.senderName || 'BELUM PILIH PENGIRIM'} •{' '}
                                    <span className="text-amber-400">
                                        {engineState.activeBrand || 'BELUM PILIH MEREK'}
                                    </span>
                                </p>
                                <div className="text-7xl md:text-8xl font-black font-mono tracking-tight text-white tabular-nums">
                                    {activeBrandCount}
                                </div>
                                <p className="text-sm font-bold text-slate-300">
                                    Terbilang:{' '}
                                    <span className="text-emerald-400 capitalize">
                                        {numberToIndonesianWords(activeBrandCount)}
                                    </span>{' '}
                                    | Berikutnya:{' '}
                                    <span className="text-amber-400 font-mono font-black">
                                        {activeBrandCount + 1}
                                    </span>
                                </p>
                            </div>

                            <div className="md:col-span-5 flex flex-col items-center justify-center gap-3">
                                <div className="relative flex items-center justify-center">
                                    {handsFreeActive && (
                                        <>
                                            <span
                                                className="absolute rounded-full bg-emerald-500/20 animate-ping"
                                                style={{ width: 140, height: 140 }}
                                            />
                                            <span
                                                className="absolute rounded-full bg-emerald-400/20 transition-transform duration-100"
                                                style={{
                                                    width: 120,
                                                    height: 120,
                                                    transform: `scale(${1 + micLevel * 0.35})`,
                                                }}
                                            />
                                        </>
                                    )}
                                    <button
                                        type="button"
                                        onClick={toggleHandsFree}
                                        className={`relative z-10 w-28 h-28 rounded-full flex flex-col items-center justify-center gap-1 font-black text-xs shadow-2xl transition-all cursor-pointer active:scale-95 ${
                                            handsFreeActive
                                                ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/30 ring-4 ring-rose-400/40'
                                                : 'bg-gradient-to-br from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 shadow-emerald-500/30'
                                        }`}
                                    >
                                        {handsFreeActive ? <MicOff size={32} /> : <Mic size={32} />}
                                        <span>{handsFreeActive ? 'MATIKAN MIC' : 'MULAI SUARA'}</span>
                                    </button>
                                </div>

                                <div className="flex flex-wrap justify-center gap-2 pt-1">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            commitEngineResult(
                                                applyQueryStatus(engineStateRef.current, 'Cek hitungan sekarang'),
                                                { suppressTts: false }
                                            )
                                        }
                                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-cyan-300 cursor-pointer"
                                    >
                                        🔊 Sekarang Berapa?
                                    </button>
                                </div>
                            </div>
                        </div>

                        {/* Live Transcript & Corrective AI Voice Feedback Box */}
                        <div
                            className={`rounded-2xl p-4 border transition-colors ${
                                lastIsError
                                    ? 'bg-rose-500/15 border-rose-500/60'
                                    : 'bg-slate-950 border-slate-800'
                            }`}
                        >
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                                <div>
                                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1">
                                        Suara Kuli / Terdengar:
                                    </span>
                                    <p className="font-mono text-slate-200 min-h-[20px]">
                                        {interimTranscript ? (
                                            <span className="text-amber-300 italic">{interimTranscript}...</span>
                                        ) : lastHeardText ? (
                                            `"${lastHeardText}"`
                                        ) : (
                                            <span className="text-slate-600">Menunggu ucapan suara...</span>
                                        )}
                                    </p>
                                </div>
                                <div>
                                    <span
                                        className={`text-[10px] font-black uppercase tracking-wider block mb-1 ${
                                            lastIsError ? 'text-rose-400' : 'text-emerald-400'
                                        }`}
                                    >
                                        {lastIsError ? '⚠️ KOREKSI SUARA AI:' : 'Balasan / Status AI:'}
                                    </span>
                                    <p
                                        className={`font-bold ${
                                            lastIsError ? 'text-rose-200' : 'text-emerald-200'
                                        }`}
                                    >
                                        {lastAiReply}
                                    </p>
                                </div>
                            </div>

                            {engineState.pendingJumpTarget != null && (
                                <div className="mt-3 pt-3 border-t border-rose-500/30 flex flex-wrap items-center gap-2">
                                    <span className="text-xs font-bold text-rose-200">
                                        Aksi Cepat Koreksi Lompatan:
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            commitEngineResult(
                                                applyExactCount(
                                                    engineStateRef.current,
                                                    activeBrandCount,
                                                    'Tetap hitungan sebelumnya'
                                                )
                                            )
                                        }
                                        className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-extrabold cursor-pointer"
                                    >
                                        Tetap {activeBrandCount} (Lanjut {activeBrandCount + 1})
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            commitEngineResult(
                                                applyExactCount(
                                                    engineStateRef.current,
                                                    engineState.pendingJumpTarget!,
                                                    `Tetap ${engineState.pendingJumpTarget}`,
                                                    'Lompatan diterima.'
                                                )
                                            )
                                        }
                                        className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black cursor-pointer"
                                    >
                                        Terima Lompatan ke {engineState.pendingJumpTarget}
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Quick Manual Controls + Session Controls */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        commitEngineResult(
                                            applyDeltaCount(
                                                engineStateRef.current,
                                                1,
                                                'count',
                                                '+1 Manual',
                                                speechModeRef.current
                                            )
                                        )
                                    }
                                    className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer active:scale-95"
                                >
                                    <Plus size={15} /> +1 Karung
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        commitEngineResult(
                                            applyDeltaCount(
                                                engineStateRef.current,
                                                -1,
                                                'correction',
                                                '-1 Manual',
                                                speechModeRef.current
                                            )
                                        )
                                    }
                                    className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs flex items-center gap-1 cursor-pointer"
                                >
                                    <Minus size={14} /> -1
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        commitEngineResult(
                                            applyUndoLastEvent(
                                                engineStateRef.current,
                                                eventsRef.current,
                                                'Undo Manual'
                                            )
                                        )
                                    }
                                    className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                                >
                                    <RotateCcw size={14} /> Undo
                                </button>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                {engineState.status === 'active' ? (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            commitEngineResult(
                                                applyPauseSession(engineStateRef.current, 'Tombol Berhenti Sementara')
                                            )
                                        }
                                        className="px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer"
                                    >
                                        <Pause size={14} /> Hentikan Sementara (Stop)
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            commitEngineResult(
                                                applyResumeSession(engineStateRef.current, 'Tombol Lanjutkan Hitungan')
                                            )
                                        }
                                        className="px-4 py-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer"
                                    >
                                        <Play size={14} /> Lanjutkan Hitungan
                                    </button>
                                )}

                                <button
                                    type="button"
                                    onClick={() =>
                                        commitEngineResult(
                                            applyCloseSession(engineStateRef.current, 'Tombol Tutup Sesi Pengirim')
                                        )
                                    }
                                    disabled={!engineState.senderName}
                                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer"
                                >
                                    <Square size={14} /> Tutup Sesi Pengirim
                                </button>
                            </div>
                        </div>

                        {/* Text Command Tester / Backup Input */}
                        <form
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (!manualCmdInput.trim()) return;
                                if (voiceEngine === 'gemini_live' && liveClientRef.current && handsFreeActive) {
                                    liveClientRef.current.sendTextHint(manualCmdInput);
                                } else {
                                    handleLocalTranscript(manualCmdInput);
                                }
                                setManualCmdInput('');
                            }}
                            className="flex gap-2 pt-2 border-t border-slate-800"
                        >
                            <input
                                type="text"
                                placeholder="Uji / ketik ucapan manual (mis: 'satu', 'lima enam delapan', 'sekarang berapa', 'ganti merek Tajuk', 'tutup sesi')..."
                                value={manualCmdInput}
                                onChange={(e) => setManualCmdInput(e.target.value)}
                                className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-blue-500"
                            />
                            <button
                                type="submit"
                                disabled={!manualCmdInput.trim()}
                                className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                            >
                                <Send size={13} /> Kirim
                            </button>
                        </form>
                    </section>

                    {/* ── 3. PANDUAN PERINTAH SUARA HANDS-FREE ── */}
                    <section className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setShowGuide(!showGuide)}
                            className="w-full px-5 py-3 flex items-center justify-between text-xs font-extrabold text-slate-300 hover:bg-slate-800/60 cursor-pointer"
                        >
                            <span className="flex items-center gap-2">
                                <HelpCircle size={15} className="text-blue-400" />
                                Panduan Lengkap Perintah Suara Hands-Free Kuli
                            </span>
                            {showGuide ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                        </button>
                        {showGuide && (
                            <div className="px-5 pb-4 pt-1 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs border-t border-slate-800">
                                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                    <p className="font-black text-emerald-400">1. Pilih Pengirim &amp; Merek</p>
                                    <p className="text-slate-400">• &quot;Pilih pengirim Toko Sumber&quot;</p>
                                    <p className="text-slate-400">• &quot;Pilih merek Bima Brebes&quot;</p>
                                    <p className="text-slate-400">• &quot;Ganti merek Super Nganjuk&quot;</p>
                                </div>
                                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                    <p className="font-black text-amber-400">2. Hitung &amp; Anti-Lompat</p>
                                    <p className="text-slate-400">• &quot;Satu&quot;, &quot;Dua&quot;, &quot;Tiga&quot; ... / &quot;Tambah lima&quot;</p>
                                    <p className="text-slate-400">• Salah lompat / dobel otomatis ditegur suara</p>
                                    <p className="text-slate-400">• &quot;Undo&quot;, &quot;Kurangi 1&quot;, &quot;Koreksi jadi 15&quot;, &quot;Tetap 17&quot;</p>
                                </div>
                                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                    <p className="font-black text-cyan-400">3. Tanya Posisi &amp; Jeda</p>
                                    <p className="text-slate-400">• &quot;Sekarang sudah hitungan ke berapa?&quot;</p>
                                    <p className="text-slate-400">• &quot;Total berapa?&quot;</p>
                                    <p className="text-slate-400">• &quot;Berhenti&quot; / &quot;Stop dulu&quot; / &quot;Pause&quot;</p>
                                </div>
                                <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1">
                                    <p className="font-black text-rose-400">4. Lanjut &amp; Tutup Sesi</p>
                                    <p className="text-slate-400">• &quot;Lanjut&quot; / &quot;Lanjutkan&quot; (lanjut dari stop/tutup)</p>
                                    <p className="text-slate-400">• &quot;Tutup sesi&quot; / &quot;Selesai pengirim&quot;</p>
                                    <p className="text-slate-400">• Rekap total otomatis dibacakan &amp; tersimpan</p>
                                </div>
                            </div>
                        )}
                    </section>

                    {/* ── 4. RINCIAN MEREK SESI AKTIF + LOG AUDIT ── */}
                    <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        {/* Per-Brand Summary */}
                        <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3">
                            <div className="flex items-center justify-between">
                                <h3 className="text-xs font-black uppercase tracking-wider text-slate-400">
                                    Rincian Merek Sesi Ini
                                </h3>
                                {engineState.senderName && (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            handleCopyWaRecap({
                                                id: activeSessionId || 'current',
                                                sessionCode: activeSessionCode || 'DRAFT',
                                                senderName: engineState.senderName,
                                                brands: engineState.brands,
                                                totalCount: engineState.totalCount,
                                                status: engineState.status,
                                                updatedAt: new Date(),
                                            })
                                        }
                                        className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                    >
                                        {copiedId === (activeSessionId || 'current') ? (
                                            <Check size={12} />
                                        ) : (
                                            <Copy size={12} />
                                        )}
                                        {copiedId === (activeSessionId || 'current') ? 'Tersalin!' : 'Salin Rekap WA'}
                                    </button>
                                )}
                            </div>

                            {engineState.brands.length === 0 ? (
                                <p className="text-xs text-slate-500 py-4 text-center">
                                    Belum ada merek bawang dihitung pada sesi ini.
                                </p>
                            ) : (
                                <div className="space-y-2">
                                    {engineState.brands.map((b) => {
                                        const isCurrent =
                                            b.brandName.toLowerCase() === engineState.activeBrand.toLowerCase();
                                        return (
                                            <div
                                                key={b.brandName}
                                                onClick={() => handlePickBrand(b.brandName)}
                                                className={`p-3 rounded-2xl border flex items-center justify-between cursor-pointer transition-colors ${
                                                    isCurrent
                                                        ? 'bg-amber-500/10 border-amber-500/50'
                                                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'
                                                }`}
                                            >
                                                <div>
                                                    <p className="text-sm font-extrabold text-white">
                                                        {b.brandName}
                                                        {isCurrent && (
                                                            <span className="ml-2 text-[10px] font-black text-amber-400 uppercase">
                                                                • Aktif
                                                            </span>
                                                        )}
                                                    </p>
                                                    <p className="text-[11px] text-slate-500 font-mono">
                                                        Update:{' '}
                                                        {new Date(b.updatedAt).toLocaleTimeString('id-ID')}
                                                    </p>
                                                </div>
                                                <div className="text-right">
                                                    <span className="text-xl font-black font-mono text-emerald-400">
                                                        {b.count}
                                                    </span>
                                                    <span className="block text-[10px] text-slate-500">karung</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <div className="pt-2 border-t border-slate-800 flex items-center justify-between px-1">
                                        <span className="text-xs font-black uppercase text-slate-400">
                                            Total Pengirim
                                        </span>
                                        <span className="text-lg font-black font-mono text-white">
                                            {engineState.totalCount} Karung
                                        </span>
                                    </div>
                                </div>
                            )}

                            <div>
                                <label className="block text-[11px] font-bold text-slate-400 mb-1">
                                    Catatan Sesi (Opsional):
                                </label>
                                <input
                                    type="text"
                                    placeholder="Misal: 2 karung basah / truk L 9988..."
                                    value={sessionNotes}
                                    onChange={(e) => {
                                        setSessionNotes(e.target.value);
                                        sessionNotesRef.current = e.target.value;
                                    }}
                                    onBlur={() => {
                                        if (activeSessionIdRef.current) {
                                            void updateHitungBawangSession(activeSessionIdRef.current, {
                                                notes: sessionNotesRef.current,
                                            });
                                        }
                                    }}
                                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 outline-none focus:border-slate-600"
                                />
                            </div>
                        </div>

                        {/* Live Audit Timeline */}
                        <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3">
                            <h3 className="text-xs font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                                <Clock size={14} className="text-blue-400" /> Log Suara &amp; Koreksi Real-Time (
                                {events.length})
                            </h3>
                            <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                                {events.length === 0 ? (
                                    <p className="text-xs text-slate-500 py-8 text-center">
                                        Log setiap angka, ganti merek, jeda, dan koreksi AI akan muncul real-time di sini.
                                    </p>
                                ) : (
                                    [...events].reverse().map((ev) => (
                                        <div
                                            key={ev.id}
                                            className={`p-3 rounded-2xl border text-xs ${
                                                ev.isError
                                                    ? 'bg-rose-500/10 border-rose-500/40'
                                                    : 'bg-slate-950 border-slate-800'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2 mb-1">
                                                <div className="flex items-center gap-2">
                                                    <span
                                                        className={`text-[10px] font-black uppercase px-2 py-0.5 rounded ${
                                                            ev.isError
                                                                ? 'bg-rose-500/20 text-rose-300'
                                                                : 'bg-slate-800 text-emerald-300'
                                                        }`}
                                                    >
                                                        {ev.type}
                                                    </span>
                                                    <span className="font-bold text-amber-300">{ev.brandName}</span>
                                                    <span className="font-mono text-slate-400">
                                                        {ev.previousCount} →{' '}
                                                        <strong className="text-white">{ev.newCount}</strong>
                                                    </span>
                                                </div>
                                                <span className="text-[10px] font-mono text-slate-500">
                                                    {new Date(ev.timestamp).toLocaleTimeString('id-ID')}
                                                </span>
                                            </div>
                                            {ev.spokenText && (
                                                <p className="text-slate-400">
                                                    Suara: <span className="text-slate-200">&quot;{ev.spokenText}&quot;</span>
                                                </p>
                                            )}
                                            {ev.aiResponse && (
                                                <p className={ev.isError ? 'text-rose-200 font-bold' : 'text-emerald-300/90'}>
                                                    AI: {ev.aiResponse}
                                                </p>
                                            )}
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </section>

                    {/* ── 5. RIWAYAT & LANJUTKAN SESI TERSIMPAN ── */}
                    <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
                                <History size={16} className="text-emerald-400" />
                                Riwayat &amp; Lanjutkan Sesi Hitungan ({filteredHistory.length})
                            </h3>
                            <div className="flex flex-wrap items-center gap-2">
                                <input
                                    type="text"
                                    placeholder="Cari pengirim / kode / merek..."
                                    value={historySearch}
                                    onChange={(e) => setHistorySearch(e.target.value)}
                                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-500"
                                />
                                <select
                                    value={historyFilter}
                                    onChange={(e) => setHistoryFilter(e.target.value as any)}
                                    className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-200 outline-none"
                                >
                                    <option value="all">Semua Status</option>
                                    <option value="active">Aktif</option>
                                    <option value="paused">Dihentikan (Paused)</option>
                                    <option value="completed">Ditutup (Selesai)</option>
                                </select>
                            </div>
                        </div>

                        {filteredHistory.length === 0 ? (
                            <p className="text-xs text-slate-500 text-center py-6">
                                Belum ada sesi hitungan tersimpan di Firestore.
                            </p>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                {filteredHistory.map((sess) => {
                                    const isLoaded = activeSessionId === sess.id;
                                    return (
                                        <div
                                            key={sess.id}
                                            className={`p-4 rounded-2xl border space-y-2.5 ${
                                                isLoaded
                                                    ? 'bg-emerald-500/10 border-emerald-500/50'
                                                    : 'bg-slate-950 border-slate-800'
                                            }`}
                                        >
                                            <div className="flex items-start justify-between gap-2">
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-mono text-[10px] font-bold text-slate-400">
                                                            {sess.sessionCode}
                                                        </span>
                                                        <span
                                                            className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                                                                sess.status === 'active'
                                                                    ? 'bg-emerald-500/20 text-emerald-300'
                                                                    : sess.status === 'paused'
                                                                      ? 'bg-amber-500/20 text-amber-300'
                                                                      : 'bg-blue-500/20 text-blue-300'
                                                            }`}
                                                        >
                                                            {sess.status === 'paused'
                                                                ? 'Dihentikan'
                                                                : sess.status === 'completed'
                                                                  ? 'Ditutup'
                                                                  : 'Aktif'}
                                                        </span>
                                                    </div>
                                                    <h4 className="text-sm font-black text-white mt-0.5">
                                                        {sess.senderName}
                                                    </h4>
                                                    <p className="text-[11px] text-slate-400">
                                                        Merek:{' '}
                                                        {sess.brands
                                                            .filter((b) => b.count > 0 || b.brandName === sess.activeBrand)
                                                            .map((b) => `${b.brandName} (${b.count})`)
                                                            .join(', ') || '-'}
                                                    </p>
                                                </div>
                                                <div className="text-right shrink-0">
                                                    <span className="text-2xl font-black font-mono text-emerald-400">
                                                        {sess.totalCount}
                                                    </span>
                                                    <span className="block text-[10px] text-slate-500">karung</span>
                                                </div>
                                            </div>

                                            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                                                <span className="text-[10px] text-slate-500">
                                                    {sess.updatedAt.toLocaleString('id-ID')} • {sess.createdByName}
                                                </span>
                                                <div className="flex items-center gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleResumeSavedSession(sess)}
                                                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold flex items-center gap-1 cursor-pointer"
                                                    >
                                                        <Play size={11} /> Lanjutkan Hitungan
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCopyWaRecap(sess)}
                                                        className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                                    >
                                                        {copiedId === sess.id ? <Check size={11} /> : <Copy size={11} />}
                                                        WA
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (confirm(`Hapus sesi ${sess.sessionCode} (${sess.senderName})?`)) {
                                                                void deleteHitungBawangSession(sess.id);
                                                            }
                                                        }}
                                                        className="p-1.5 rounded-xl bg-slate-800 hover:bg-rose-500/20 text-rose-400 cursor-pointer"
                                                        title="Hapus sesi"
                                                    >
                                                        <Trash2 size={13} />
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                </main>
            </div>
        </ProtectedRoute>
    );
}

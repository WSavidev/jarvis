import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onspeechstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface WindowWithSpeech extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

export type WakeModeStatus = 'off' | 'standby' | 'awake';

function normalizePtText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const WAKE_WORD_REGEX = /\b(jarvis|jarves|jarvas|jarvisss|yarvis)\b[,.:;!?]*/i;

export function useJarvisAudio(onTranscriptReady: (text: string) => void) {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [wakeStatus, setWakeStatus] = useState<WakeModeStatus>('off');

  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const continuousModeRef = useRef(false);
  const wakeWordModeRef = useRef(false);
  const awakeUntilRef = useRef<number>(0);
  const awakeTimerRef = useRef<number | null>(null);
  const isSpeakingRef = useRef(false);
  const onTranscriptRef = useRef(onTranscriptReady);
  onTranscriptRef.current = onTranscriptReady;

  const getAudioContext = useCallback(() => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      audioCtxRef.current = new Ctx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const stopMeterLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startAnalyserMeter = useCallback(
    (analyser: AnalyserNode) => {
      stopMeterLoop();
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        const sampleCount = Math.min(dataArray.length, 48);
        for (let i = 0; i < sampleCount; i++) {
          sum += dataArray[i];
        }
        const avg = sum / Math.max(1, sampleCount) / 255;
        setAudioLevel(Math.min(1, avg * 1.9));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [stopMeterLoop]
  );

  const stopSpeaking = useCallback(() => {
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch {
        // ignore
      }
      currentSourceRef.current = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    stopMeterLoop();
  }, [stopMeterLoop]);

  const clearAwakeWindow = useCallback(() => {
    awakeUntilRef.current = 0;
    if (awakeTimerRef.current !== null) {
      window.clearTimeout(awakeTimerRef.current);
      awakeTimerRef.current = null;
    }
    if (wakeWordModeRef.current) {
      setWakeStatus('standby');
    } else {
      setWakeStatus('off');
    }
  }, []);

  const armAwakeWindow = useCallback(() => {
    awakeUntilRef.current = Date.now() + 9000;
    setWakeStatus('awake');
    if (awakeTimerRef.current !== null) {
      window.clearTimeout(awakeTimerRef.current);
    }
    awakeTimerRef.current = window.setTimeout(() => {
      clearAwakeWindow();
    }, 9000);
  }, [clearAwakeWindow]);

  const processRecognizedTranscript = useCallback(
    (rawTranscript: string) => {
      const trimmed = rawTranscript.trim();
      if (!trimmed) return;

      if (!wakeWordModeRef.current) {
        if (isSpeakingRef.current) {
          stopSpeaking();
        }
        onTranscriptRef.current(trimmed);
        return;
      }

      const normalized = normalizePtText(trimmed);
      const match = WAKE_WORD_REGEX.exec(normalized);

      if (match) {
        // Wake-word detectada -> interrompe fala atual (Barge-In)
        if (isSpeakingRef.current) {
          stopSpeaking();
        }
        const matchEnd = match.index + match[0].length;
        const remainderNormalized = normalized.slice(matchEnd).trim();
        const remainderRaw = trimmed.slice(matchEnd).trim();

        if (remainderNormalized.length >= 2) {
          clearAwakeWindow();
          onTranscriptRef.current(remainderRaw || remainderNormalized);
        } else {
          armAwakeWindow();
        }
        return;
      }

      // Se a janela pós-wake-word está aberta, envia o próximo comando diretamente
      if (Date.now() <= awakeUntilRef.current) {
        if (isSpeakingRef.current) {
          stopSpeaking();
        }
        clearAwakeWindow();
        onTranscriptRef.current(trimmed);
      }
    },
    [armAwakeWindow, clearAwakeWindow, stopSpeaking]
  );

  const stopListening = useCallback(() => {
    continuousModeRef.current = false;
    wakeWordModeRef.current = false;
    awakeUntilRef.current = 0;
    if (awakeTimerRef.current !== null) {
      window.clearTimeout(awakeTimerRef.current);
      awakeTimerRef.current = null;
    }
    setWakeStatus('off');

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    setIsListening(false);
    stopMeterLoop();
  }, [stopMeterLoop]);

  const startListening = useCallback(
    async (continuous = false, wakeWord = false) => {
      if (isListening) {
        stopListening();
        return;
      }

      // Barge-In ao ativar escuta enquanto o J.A.R.V.I.S. fala
      if (isSpeakingRef.current) {
        stopSpeaking();
      }

      continuousModeRef.current = continuous;
      wakeWordModeRef.current = continuous && wakeWord;
      setWakeStatus(continuous && wakeWord ? 'standby' : 'off');

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        micStreamRef.current = stream;

        const ctx = getAudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);
        startAnalyserMeter(analyser);

        setIsListening(true);

        const win = window as unknown as WindowWithSpeech;
        const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

        if (SpeechRec) {
          const rec = new SpeechRec();
          rec.lang = 'pt-BR';
          rec.continuous = continuous;
          rec.interimResults = true;

          rec.onspeechstart = () => {
            if (!wakeWordModeRef.current && isSpeakingRef.current) {
              stopSpeaking();
            }
          };

          rec.onresult = (event) => {
            const results = event.results;
            const last = results[results.length - 1];
            if (!last) return;

            const transcript = last[0]?.transcript?.trim() || '';
            if (!transcript) return;

            if (!last.isFinal) {
              // Barge-in imediato durante fala interina quando detectar wake-word ou modo direto
              if (isSpeakingRef.current) {
                const norm = normalizePtText(transcript);
                if (!wakeWordModeRef.current || WAKE_WORD_REGEX.test(norm)) {
                  stopSpeaking();
                }
              }
              return;
            }

            processRecognizedTranscript(transcript);
          };

          rec.onerror = () => {
            if (!continuousModeRef.current) {
              stopListening();
            }
          };

          rec.onend = () => {
            if (continuousModeRef.current && micStreamRef.current) {
              try {
                rec.start();
              } catch {
                stopListening();
              }
            } else {
              stopListening();
            }
          };

          recognitionRef.current = rec;
          rec.start();
        } else {
          // Fallback: MediaRecorder -> /api/jarvis/transcribe
          const mimeType = MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : 'audio/mp4';
          const recorder = new MediaRecorder(stream, { mimeType });
          const chunks: Blob[] = [];
          recorder.ondataavailable = (e) => {
            if (e.data.size > 0) chunks.push(e.data);
          };
          recorder.onstop = async () => {
            if (chunks.length === 0) return;
            const blob = new Blob(chunks, { type: mimeType });
            const reader = new FileReader();
            reader.onloadend = async () => {
              const dataUrl = String(reader.result || '');
              const base64 = dataUrl.split(',')[1];
              if (!base64) return;
              try {
                const res = await fetch('/api/jarvis/transcribe', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ audioBase64: base64, mimeType }),
                });
                if (res.ok) {
                  const raw = await res.text();
                  const cleaned = raw.replace(/```json|```/g, '').trim();
                  try {
                    const data = JSON.parse(cleaned) as { transcript?: string };
                    if (data.transcript) {
                      processRecognizedTranscript(data.transcript);
                    }
                  } catch {
                    if (cleaned && !cleaned.startsWith('<')) {
                      processRecognizedTranscript(cleaned);
                    }
                  }
                }
              } catch {
                // silent fallback
              }
            };
            reader.readAsDataURL(blob);
          };
          mediaRecorderRef.current = recorder;
          recorder.start();
        }
      } catch {
        stopListening();
      }
    },
    [
      getAudioContext,
      isListening,
      processRecognizedTranscript,
      startAnalyserMeter,
      stopListening,
      stopSpeaking,
    ]
  );

  const speakText = useCallback(
    async (text: string) => {
      stopSpeaking();
      if (!text.trim()) return;

      isSpeakingRef.current = true;
      setIsSpeaking(true);

      try {
        const res = await fetch('/api/jarvis/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });

        if (!res.ok) {
          throw new Error('TTS endpoint unavailable');
        }

        const rawTts = await res.text();
        const cleanedTts = rawTts.replace(/```json|```/g, '').trim();
        let data: { audioBase64?: string; mimeType?: string } | null = null;
        if (cleanedTts && !cleanedTts.startsWith('<')) {
          try {
            data = JSON.parse(cleanedTts) as {
              audioBase64?: string;
              mimeType?: string;
            };
          } catch {
            data = null;
          }
        }

        if (!data?.audioBase64) {
          throw new Error('TTS payload invalid');
        }

        // Se houve Barge-In enquanto o áudio era baixado, cancela reprodução
        if (!isSpeakingRef.current) return;

        const binary = atob(data.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }

        const ctx = getAudioContext();
        const audioBuffer = await ctx.decodeAudioData(bytes.buffer);
        if (!isSpeakingRef.current) return;

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;

        source.connect(analyser);
        analyser.connect(ctx.destination);

        currentSourceRef.current = source;
        startAnalyserMeter(analyser);

        source.onended = () => {
          currentSourceRef.current = null;
          isSpeakingRef.current = false;
          setIsSpeaking(false);
          stopMeterLoop();
        };

        source.start(0);
      } catch {
        if (!isSpeakingRef.current) return;
        if ('speechSynthesis' in window) {
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = 'pt-BR';
          utterance.rate = 1.02;
          utterance.pitch = 0.92;
          utterance.onend = () => {
            isSpeakingRef.current = false;
            setIsSpeaking(false);
            stopMeterLoop();
          };
          utterance.onerror = () => {
            isSpeakingRef.current = false;
            setIsSpeaking(false);
            stopMeterLoop();
          };
          window.speechSynthesis.speak(utterance);
        } else {
          isSpeakingRef.current = false;
          setIsSpeaking(false);
        }
      }
    },
    [getAudioContext, startAnalyserMeter, stopMeterLoop, stopSpeaking]
  );

  const playAlertChime = useCallback(() => {
    try {
      const ctx = getAudioContext();
      const now = ctx.currentTime;
      const notes = [880, 1174.66, 1318.5];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.3);
      });
    } catch {
      // ignore audio context errors
    }
  }, [getAudioContext]);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
    };
  }, [stopListening, stopSpeaking]);

  return {
    isListening,
    isSpeaking,
    audioLevel,
    wakeStatus,
    startListening,
    stopListening,
    speakText,
    stopSpeaking,
    playAlertChime,
  };
}

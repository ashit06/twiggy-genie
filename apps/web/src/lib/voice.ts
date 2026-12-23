// B2: voice in (Web Speech recognition) and out (speech synthesis). Feature
// detected; the UI hides the controls where the browser lacks them. A spoken
// "yes" is sent as an ordinary message, so it meets the same server-side
// consent check as a typed one (LLD 8.6).

interface RecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canListen = (): boolean => recognitionCtor() !== null;
export const canSpeak = (): boolean =>
  typeof window !== 'undefined' && !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function';

export interface Listener {
  stop(): void;
}

export function listen(handlers: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): Listener | null {
  const Ctor = recognitionCtor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = 'en-IN';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      const t = r[0]?.transcript ?? '';
      if (r.isFinal) finalText += t;
      else interim += t;
    }
    if (interim) handlers.onInterim(finalText + interim);
  };
  rec.onerror = (e) => {
    const msg =
      e.error === 'not-allowed' || e.error === 'service-not-allowed'
        ? 'Microphone access was blocked. Allow it in your browser settings to talk to Genie.'
        : e.error === 'no-speech'
          ? "I didn't catch that. Tap the mic and try again."
          : 'Voice input stopped. You can type instead.';
    handlers.onError(msg);
  };
  rec.onend = () => {
    const text = finalText.trim();
    if (text) handlers.onFinal(text);
    handlers.onEnd();
  };
  try {
    rec.start();
  } catch {
    handlers.onError('Voice input could not start. You can type instead.');
    return null;
  }
  return { stop: () => rec.stop() };
}

/** Plain text for reading aloud: drops markdown marks and rupee symbols read badly by some voices. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]/g, '')
    .replace(/₹\s?(\d+(?:,\d+)*)/g, '$1 rupees')
    .replace(/\s+/g, ' ')
    .trim();
}

export function speak(text: string): void {
  if (!canSpeak() || !text) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(speakable(text));
  u.lang = 'en-IN';
  const voice = synth.getVoices().find((v) => v.lang === 'en-IN') ?? null;
  if (voice) u.voice = voice;
  synth.speak(u);
}

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

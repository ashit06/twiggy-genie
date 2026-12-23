import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { canListen, canSpeak, listen, type Listener } from '../lib/voice';
import { MicIcon, SendIcon, SpeakerIcon } from './Icons';

/** Message box with voice input (B2) and a read-aloud toggle. Voice controls are hidden where unsupported. */
export function Composer({
  busy,
  onSend,
  speakReplies,
  onSpeakReplies,
  focusSignal,
}: {
  busy: boolean;
  onSend: (text: string, via: 'typed' | 'voice') => void;
  speakReplies: boolean;
  onSpeakReplies: (on: boolean) => void;
  focusSignal: number;
}) {
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [heldNote, setHeldNote] = useState(false);
  // The recogniser calls back later, so it reads busy through a ref, not the closure.
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  const listener = useRef<Listener | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [mic] = useState(canListen);
  const [speaker] = useState(canSpeak);

  useEffect(() => {
    if (focusSignal) input.current?.focus();
  }, [focusSignal]);
  useEffect(() => () => listener.current?.stop(), []);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    onSend(t, 'typed');
    setText('');
    setHeldNote(false);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const toggleMic = () => {
    if (listening) {
      listener.current?.stop();
      return;
    }
    setVoiceError(null);
    setHeldNote(false);
    const l = listen({
      onInterim: (t) => setText(t),
      onFinal: (t) => {
        // While a reply is still streaming nothing can be sent, so keep the
        // words in the box and say so, instead of dropping them.
        if (busyRef.current) {
          setText(t);
          setHeldNote(true);
          return;
        }
        setText('');
        onSend(t, 'voice');
      },
      onError: (m) => setVoiceError(m),
      onEnd: () => {
        setListening(false);
        listener.current = null;
      },
    });
    if (l) {
      listener.current = l;
      setListening(true);
    }
  };

  return (
    <form className="composer" onSubmit={submit}>
      {voiceError ? (
        <p className="composer-note field-error" role="alert">
          {voiceError}
        </p>
      ) : heldNote ? (
        <p className="composer-note" role="status">
          Genie is still replying. Your words are in the box; send them when it finishes.
        </p>
      ) : listening ? (
        <p className="composer-note" role="status">
          <span className="rec-dot" aria-hidden="true" /> Listening… speak now
        </p>
      ) : null}
      <div className="composer-row">
        {mic ? (
          <button
            type="button"
            className={`icon-btn ${listening ? 'mic-live' : ''}`}
            aria-pressed={listening}
            aria-label={listening ? 'Stop voice input' : 'Speak your order'}
            onClick={toggleMic}
            disabled={busy && !listening}
          >
            <MicIcon />
          </button>
        ) : null}
        <label htmlFor="composer-input" className="visually-hidden">
          Message Genie
        </label>
        <textarea
          id="composer-input"
          ref={input}
          className="composer-input"
          rows={1}
          placeholder="What are you craving?"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          maxLength={4000}
          autoComplete="off"
        />
        {speaker ? (
          <button
            type="button"
            className="icon-btn"
            aria-pressed={speakReplies}
            aria-label="Read replies aloud"
            title="Read replies aloud"
            onClick={() => onSpeakReplies(!speakReplies)}
          >
            <SpeakerIcon />
          </button>
        ) : null}
        <button type="submit" className="btn btn-primary send-btn" disabled={busy || !text.trim()} aria-label="Send message">
          <SendIcon />
          <span className="send-label">Send</span>
        </button>
      </div>
    </form>
  );
}

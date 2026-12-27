import { useCallback, useEffect, useRef, useState } from 'react';
import { clearCursorNote, heardStudent } from './agentCursor';
import { crisisShown, whileScreening } from './crisisStay.mjs';
import { LIMIT_EVENT, apiFetch, authOnlyHeaders, authorizedFetch, getUserId } from './api';
import { applyResults, dictationInterim, dictationText, finishDictation, startDictation } from './dictation.mjs';
import { tutorVoice } from './tutorPrefs';
import {
  cloudVoiceAllowed, createBargeIn, createTurnDetector, createVoiceChoice, fallbackNote, levelFrom, micProblem, pickBrowserVoice,
  MIC_AGAIN_NOTE, SLOW_PAGE_NOTE, isListeningNote, listenFallback, recordingType, speakableReply, splitSentences, isCrisisSpoken,
} from './voiceMode.mjs';
import { QUIZ_COUNT, advance, eventFor, progressLine, screenAfterQuizFailure, spokenIntent, startQuiz, turnBody, VERDICT_LABEL } from './voiceQuiz.mjs';

// Tutor voice mode's engine (components/VoiceMode.js draws it; the rules are in lib/voiceMode.mjs).
// The microphone goes on only in start() (the student opened voice mode) and off in end(). Each turn:
//   listening: the turn is recorded for the Whisper path and, where the browser has speech recognition, heard
//     live for the caption (and written down by it when the Whisper path isn't there); about 800ms of silence
//     after the student talks, or a tap, ends the turn;
//   thinking: the words go to the Tutor through useTutorChat's sendVoice (the one Tutor client), so the turn
//     is saved in the chat as a normal message, and T4b's lines show as captions;
//   speaking: the reply sentence by sentence, the next sentence fetched while one plays; the cloud voice for
//     Pro and trial accounts (POST /tutor/speak), the browser's voice otherwise or when the cloud voice can't;
//   talking over the Tutor, a tap or Space stops the voice at once and listens again.
// Nothing is kept: audio goes to the Whisper path and is dropped; sentences are fetched and played, never cached.
// A spoken quiz ("quiz me on X"): the Tutor's reply that would open the Quiz starts it here instead (lib/voiceQuiz.mjs). Each
//   spoken turn then goes to POST /tutor/voice-quiz/turn (crisis-screened first, marked by meaning, both sides saved in the
//   chat) and its reply is spoken like any other; voice mode is never left. `quiz` is { title, progress, verdict } or null.
// A crisis reply (a Tutor turn, or a quiz turn: the quiz ends) is shown with the 988 card and spoken, then the microphone is
//   turned OFF and stays off: phase 'resting', no automatic re-listening. A tap, Space or the button listens again (start()).
//   `crisis` is the reply's text while that card shows, '' otherwise.
// The microphone button (toggleMic): off really stops the microphone. A turn being heard is dropped; a reply on its way or
//   being spoken finishes, then phase 'muted' instead of listening, until the student turns it on. It does nothing for a
//   crisis reply or after one: there the microphone is already off, and only the tap above turns it on.
// Returns { phase, heard, sent, said, cue, note, error, problem, micOn, muted, quiz, crisis, travelling, meterRef, start, interrupt, toggleMic, end }.
//   sent: the words that went to the Tutor this turn, set once when Thinking starts (the view announces them to screen readers).
//   phase: starting | listening | thinking | speaking | resting | muted | blocked; cue: '' | 'stopped' | 'missed'.

const FRAME_MS = 50;
const MAX_TURN_MS = 60000; // one turn is at most a minute of talking
const IDLE_RESTART_MS = 20000; // nobody talking: the recording starts over, so it never grows
const SETTLE_MS = 700; // speech recognition's last words arrive after it is told to stop
const WRITE_DOWN_MS = 60000; // the longest wait for a turn's audio to be written down
const MIN_AUDIO_BYTES = 1200;

export default function useVoiceMode({ tutor, onClose }) {
  const [phase, setPhase] = useState('starting');
  const [heard, setHeard] = useState('');
  const [sent, setSent] = useState('');
  const [said, setSaid] = useState('');
  const [cue, setCue] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');
  const [micOn, setMicOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [quiz, setQuiz] = useState(null);
  const [crisis, setCrisis] = useState('');
  const [travelling, setTravelling] = useState(false); // Cordia's cursor is on its way to a page a spoken reply opens
  const meterRef = useRef(null);
  const tutorRef = useRef(tutor);
  tutorRef.current = tutor;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const live = useRef(null);
  if (!live.current) live.current = { turn: 0, mic: 0, phase: 'starting', voice: createVoiceChoice(), whisper: true, fetches: new Map(), aborts: new Set() };

  // From the first sound of a turn until its answer is here, no page opens over voice mode (lib/crisisStay.mjs): the words are not
  // written down, or read by the crisis screen, yet. Every way out of the turn goes through go() or closes voice mode.
  const holdTurn = useCallback(() => {
    const s = live.current;
    heardStudent();
    if (!s.turnHeard) whileScreening(new Promise(resolve => { s.turnHeard = resolve; }));
  }, []);
  const turnOver = useCallback(() => { live.current.turnHeard?.(); live.current.turnHeard = null; }, []);
  const go = useCallback(next => {
    live.current.phase = next;
    setPhase(next);
    if (next !== 'thinking') turnOver();
  }, [turnOver]);

  // ---- Speaking ----

  const stopSpeaking = useCallback(() => {
    const s = live.current;
    s.aborts.forEach(controller => controller.abort());
    s.aborts.clear();
    s.fetches.forEach(item => item.then(result => result?.url && URL.revokeObjectURL(result.url)).catch(() => {}));
    s.fetches.clear();
    if (s.audio) { s.audio.pause(); s.audio.removeAttribute('src'); }
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
    const done = s.speechDone;
    s.speechDone = null;
    done?.();
  }, []);

  // One sentence from the cloud voice: { url } to play, or { fail: 'limit' | 'paused' | 'unavailable' }.
  const fetchSentence = useCallback(text => {
    const s = live.current;
    const controller = new AbortController();
    s.aborts.add(controller);
    return authorizedFetch('/tutor/speak', {
      method: 'POST', quietLimit: true, signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: tutorRef.current.session?.id, text, voice: tutorVoice() }),
    }).then(async response => {
      if (response.status === 402) return { fail: (await response.json().catch(() => null))?.detail?.feature === 'ai_budget' ? 'paused' : 'limit' };
      if (!response.ok) return { fail: 'unavailable' };
      return { url: URL.createObjectURL(await response.blob()) };
    }).catch(() => ({ fail: controller.signal.aborted ? 'stopped' : 'unavailable' }))
      .finally(() => s.aborts.delete(controller));
  }, []);

  const playUrl = useCallback(url => new Promise(resolve => {
    const s = live.current;
    if (!s.audio) s.audio = new Audio();
    const audio = s.audio;
    const finish = () => { audio.onended = null; audio.onerror = null; URL.revokeObjectURL(url); if (s.speechDone === finish) s.speechDone = null; resolve(true); };
    s.speechDone = finish;
    audio.onended = finish;
    audio.onerror = finish;
    audio.src = url;
    audio.play().catch(finish);
  }), []);

  const sayInBrowser = useCallback(text => new Promise(resolve => {
    const s = live.current;
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { resolve(); return; }
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickBrowserVoice(synth.getVoices(), navigator.language || 'en-US');
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; } else utterance.lang = 'en-US';
    utterance.rate = 1;
    const finish = () => { if (s.speechDone === finish) s.speechDone = null; resolve(); };
    s.speechDone = finish;
    utterance.onend = finish;
    utterance.onerror = finish;
    synth.speak(utterance);
  }), []);

  // ---- Listening ----

  const startRecorder = useCallback(() => {
    const s = live.current;
    s.recorder = null;
    if (!s.whisper || !s.stream || typeof MediaRecorder === 'undefined' || !s.type) return;
    try {
      const recorder = new MediaRecorder(s.stream, { mimeType: s.type });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
      recorder.start();
      s.recorder = { recorder, chunks };
    } catch { s.recorder = null; }
  }, []);

  // The turn's audio, or null; `keep` false drops it.
  const stopRecorder = useCallback((keep = true) => new Promise(resolve => {
    const s = live.current;
    const current = s.recorder;
    s.recorder = null;
    if (!current || current.recorder.state === 'inactive') { resolve(null); return; }
    current.recorder.onstop = () => resolve(keep ? new Blob(current.chunks, { type: s.type }) : null);
    try { current.recorder.stop(); } catch { resolve(null); }
  }), []);

  const startRecognition = useCallback(() => {
    const s = live.current;
    const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
    if (!Recognition) { s.recognition = null; return; }
    const recognition = new Recognition();
    recognition.lang = navigator.language || 'en-US';
    recognition.continuous = Boolean(s.analyser);
    recognition.interimResults = true;
    const item = { recognition, state: startDictation(''), ended: false, onEnded: null };
    recognition.onresult = event => {
      if (s.recognition !== item) return;
      if (!s.analyser) holdTurn();
      item.state = applyResults(item.state, event);
      const words = [dictationText(item.state), dictationInterim(item.state)].filter(Boolean).join(' ');
      if (words && s.phase === 'listening') { setHeard(words); setCue(''); }
    };
    recognition.onerror = () => {};
    recognition.onend = () => {
      item.ended = true;
      item.onEnded?.();
      if (s.recognition !== item || s.phase !== 'listening') return;
      // No level meter: the recognizer's own end is the end of the turn. Otherwise it timed out: start again.
      if (!s.analyser) s.finishTurn?.();
      else s.startRecognition?.();
    };
    s.recognition = item;
    try { recognition.start(); } catch { s.recognition = null; }
  }, []);

  // What speech recognition heard this turn, once it has finished.
  const stopRecognition = useCallback(() => new Promise(resolve => {
    const s = live.current;
    const item = s.recognition;
    s.recognition = null;
    if (!item) { resolve(''); return; }
    const done = () => { clearTimeout(timer); resolve(dictationText(finishDictation(item.state)).trim()); };
    const timer = setTimeout(done, SETTLE_MS);
    if (item.ended) { done(); return; }
    item.onEnded = done;
    try { item.recognition.stop(); } catch { done(); }
  }), []);

  const listen = useCallback((nextCue = '') => {
    const s = live.current;
    if (s.closed) return;
    s.heardAt = null;
    // Turned off by the student: the last words stay on screen and nothing listens until they turn it on.
    if (s.muted) { setCue(nextCue === 'missed' ? nextCue : ''); go('muted'); return; }
    if (s.opening) { s.nextCue = nextCue; go('starting'); return; } // turned on again during the reply, still opening: start() listens when it is
    go('listening');
    setCue(nextCue);
    setHeard('');
    setSent('');
    setSaid('');
    s.vad?.reset();
    s.turnStart = Date.now();
    startRecorder();
    startRecognition();
  }, [go, startRecorder, startRecognition]);

  // The audio, written down by the Whisper path; '' when it can't (and the recognizer's words are used).
  const transcribe = useCallback(async blob => {
    const s = live.current;
    if (!s.whisper || !blob || blob.size < MIN_AUDIO_BYTES) return '';
    const controller = new AbortController(); // one that never answers doesn't hold the turn (and every page) for good
    const timer = setTimeout(() => controller.abort(), WRITE_DOWN_MS);
    try {
      const response = await fetch('/api/lectures/transcribe', {
        method: 'POST', signal: controller.signal, headers: { ...authOnlyHeaders(), 'Content-Type': blob.type || s.type }, body: blob,
      });
      const data = await response.json().catch(() => null);
      if (response.status === 503 || response.status === 415) { s.whisper = false; return ''; }
      // Voice listening is limited (a rate and a monthly cap): the browser's speech recognition takes over, or the
      // student is told why. The cap stays for the session; the rate is only for the minute.
      if (response.status === 429) return { fallback: 'rate' };
      if (response.status === 402 && data?.detail?.feature === 'voice_turns') { s.whisper = false; s.whisperLimited = true; return { fallback: 'limit' }; }
      if (response.status === 402) return { limit: data?.detail };
      return response.ok ? String(data?.text || '').trim() : '';
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }, []);

  // ---- One turn ----

  // Everything that listens goes off: the recorder, the recognizer, the stream and the level meter.
  const micOff = useCallback(() => {
    const s = live.current;
    s.mic += 1; // a microphone still opening is dropped when it arrives
    s.opening = false;
    clearInterval(s.timer);
    meterRef.current?.style.setProperty('--voice-level', '0');
    stopRecorder(false);
    try { s.recognition?.recognition.abort(); } catch { /* already stopped */ }
    s.recognition = null;
    s.stream?.getTracks().forEach(track => track.stop());
    s.stream = null;
    s.context?.close().catch(() => {});
    s.context = null;
    s.analyser = null;
    setMicOn(false);
  }, [stopRecorder]);

  const end = useCallback(() => {
    const s = live.current;
    if (s.closed) return;
    s.closed = true;
    s.turn += 1;
    heardStudent(); // a page still loading, or a walk on its way, is not opened either
    turnOver();
    stopSpeaking();
    micOff();
    closeRef.current?.();
  }, [stopSpeaking, micOff]);

  // After a crisis reply: the microphone is off and nothing listens until the student taps (resume = start()).
  const rest = useCallback(() => {
    const s = live.current;
    if (s.closed) return;
    s.turn += 1;
    stopSpeaking();
    micOff();
    s.crisisRest = true;
    setCue('');
    go('resting');
  }, [go, micOff, stopSpeaking]);

  // The reply opens a page ("Opening your flashcards"): once it is said, Cordia's cursor goes there. Talking, a tap or a key
  // stops it and voice mode goes on. Once the page is open, voice mode closes: it would cover what the student asked for.
  const travel = useCallback(async (trip, turn) => {
    const s = live.current;
    const mine = {};
    s.trip = mine;
    setTravelling(true);
    const went = await trip().catch(() => null);
    if (s.trip === mine) setTravelling(false);
    if (s.closed || s.turn !== turn) return;
    if (went?.reason === 'slow') setNote(SLOW_PAGE_NOTE);
    const stayed = !went || went.status === 'stayed' || went.status === 'stopped';
    if (stayed) clearCursorNote(); // the view is back, and says what is going on; the note would sit over its controls
    else if (s.phase !== 'thinking' && s.heardAt === null) end();
  }, [end]);

  const speak = useCallback(async (answer, turn, { crisisReply = false, trip = null } = {}) => {
    const s = live.current;
    const after = () => (crisisReply ? rest() : listen());
    let cloud = s.voice.cloud(crisisReply); // a crisis reply always asks the cloud voice again (never capped)
    const sentences = splitSentences(speakableReply(answer));
    if (!sentences.length) { after(); if (trip) travel(trip, turn); return; }
    go('speaking');
    s.barge?.reset();
    const stale = () => s.turn !== turn || s.phase !== 'speaking';
    const cloudAudio = index => {
      if (!s.fetches.has(index)) s.fetches.set(index, fetchSentence(sentences[index]));
      return s.fetches.get(index);
    };
    for (let index = 0; index < sentences.length; index += 1) {
      if (stale()) return;
      setSaid(sentences[index]);
      let spoken = false;
      if (cloud) {
        const result = await cloudAudio(index);
        s.fetches.delete(index);
        if (stale()) { if (result?.url) URL.revokeObjectURL(result.url); return; }
        if (result?.url) {
          if (index + 1 < sentences.length) cloudAudio(index + 1); // the next one is ready when this one ends
          spoken = await playUrl(result.url);
        } else if (result?.fail !== 'stopped') {
          cloud = false;
          s.voice.fail();
          stopSpeaking();
          setNote(fallbackNote(result?.fail));
        }
      }
      if (stale()) return;
      if (!spoken) await sayInBrowser(sentences[index]);
    }
    if (stale()) return;
    after();
    if (trip) travel(trip, turn);
  }, [fetchSentence, go, listen, playUrl, rest, sayInBrowser, stopSpeaking, travel]);

  // A crisis reply: the quiz (if any) is over, the 988 card shows, the microphone goes off now (nothing is listened to while
  // it is spoken, and nothing after), and the reply is spoken; speak() then rests instead of listening.
  const giveCrisis = useCallback((text, turn) => {
    crisisShown(); // before the turn is over: the Tutor can write this reply itself, with no screen to say so (lib/crisisStay.mjs)
    const s = live.current;
    s.quiz = null;
    setQuiz(null);
    setCrisis(text);
    setError('');
    setNote(line => (isListeningNote(line) ? '' : line)); // nothing beside the card is about the microphone or writing words down
    micOff();
    s.crisisRest = true;
    speak(text, turn, { crisisReply: true });
  }, [micOff, speak]);

  // ---- The spoken quiz ----

  const showQuiz = useCallback(state => {
    live.current.quiz = state;
    setQuiz(state && state.phase !== 'done' ? { title: state.title, progress: progressLine(state), verdict: VERDICT_LABEL[state.verdict] || '', offer: state.phase === 'offer' } : null);
  }, []);

  // The quiz begins on the guide the Tutor's reply named: the server picks the questions and saves the first one as the
  // Tutor's reply, which is then spoken. A quiz that can't begin leaves the Tutor's own reply to be spoken as usual.
  const beginQuiz = useCallback(async (target, heardText, turn) => {
    const data = await apiFetch('/tutor/voice-quiz/start', { method: 'POST', withStatus: true, reportFailure: true, body: JSON.stringify({ guide_id: target.guideId, count: QUIZ_COUNT, heard: heardText }) });
    if (live.current.turn !== turn) return false;
    // The utterance that asked for the quiz was screened by the server first: a crisis there ends everything, like any other.
    if (data?.crisis === true && data.say) { giveCrisis(data.say, turn); return true; }
    if (!data?.say || !data.order?.length) return false;
    showQuiz(startQuiz({ guideId: target.guideId, title: data.title || target.title, order: data.order }));
    speak(data.say, turn);
    return true;
  }, [giveCrisis, showQuiz]); // eslint-disable-line react-hooks/exhaustive-deps

  // One spoken turn while the quiz runs. Resolves true when the quiz took it (false: not a quiz turn, send it to the Tutor).
  const quizTurn = useCallback(async (text, turn) => {
    const s = live.current;
    const state = s.quiz;
    if (!state || state.phase === 'done') return false;
    const user = getUserId();
    const intent = spokenIntent(text, state.phase);
    if (intent === 'other') { showQuiz(advance(state, { type: 'decline' })); return false; } // something else: the quiz is over, the Tutor answers
    const kind = intent === 'stop' && state.phase === 'offer' ? 'decline' : { answer: 'answer', skip: 'skip', repeat: 'repeat', stop: 'stop', yes: 'summary', no: 'decline' }[intent];
    const data = await apiFetch('/tutor/voice-quiz/turn', { method: 'POST', withStatus: true, reportFailure: true, body: JSON.stringify(turnBody(state, kind, text)) });
    if (s.turn !== turn) {
      // Voice mode was closed meanwhile: a crisis the server could not save, or never answered, shows in the chat.
      if (data?.crisis && data.say && !data.saved) tutorRef.current.keepSpokenCrisis(text, data.say, user);
      else if (!data?.say) await tutorRef.current.screenSpoken(text, user);
      return true;
    }
    if (!data?.say) {
      // The server never saw (or never answered) these words, so they are screened here before anything else: a crisis gets
      // the 988 reply; an unreachable screen sends them through the Tutor path (POST /chat screens); only words the screen
      // cleared go back to listening.
      const after = await screenAfterQuizFailure(apiFetch, text);
      if (s.turn !== turn) {
        if (after.next === 'crisis') tutorRef.current.keepSpokenCrisis(text, after.reply, user);
        else await tutorRef.current.screenSpoken(text, user); // closed before the full screen (the Tutor path) could read them
        return true;
      }
      if (after.next === 'crisis') { giveCrisis(after.reply, turn); return true; }
      // A plan limit or the month's AI limit (402, its upgrade window already open): words the screen cleared end voice
      // mode, as a 402 on the Tutor path does, rather than being sent to the Tutor for a second 402.
      if (data?.httpStatus === 402) { end(); return true; }
      if (after.next === 'tutor') { showQuiz(advance(state, { type: 'decline' })); return false; }
      setError(data?.detail && typeof data.detail === 'string' ? data.detail : 'Cordia could not check that answer yet.');
      listen();
      return true;
    }
    // A crisis ends the quiz; the supportive reply is shown with the 988 card and spoken, then the microphone stays off.
    if (isCrisisSpoken(data.say, data.crisis)) { giveCrisis(data.say, turn); return true; }
    showQuiz(advance(state, eventFor(kind, data.credit)));
    speak(data.say, turn);
    return true;
  }, [end, giveCrisis, listen, showQuiz]); // eslint-disable-line react-hooks/exhaustive-deps

  const takeTurn = useCallback(async () => {
    const s = live.current;
    if (s.phase !== 'listening' || s.closed) return;
    const turn = s.turn;
    const user = getUserId(); // whose words these are, if the account changes while they are out
    go('thinking');
    setError('');
    setNote(line => (line === SLOW_PAGE_NOTE ? '' : line));
    const [blob, recognized] = await Promise.all([stopRecorder(true), stopRecognition()]);
    // Ended while the words were being written down: they are not sent, only screened (a crisis shows in the chat).
    const dropped = words => (words ? tutorRef.current.screenSpoken(words, user) : null);
    if (s.turn !== turn && (recognized || getUserId() !== user)) { await dropped(recognized); return; } // (nothing recognized: the audio is written down first)
    const written = await transcribe(blob);
    if (s.turn !== turn) { await dropped((typeof written === 'string' && written) || recognized); return; }
    if (written?.limit) {
      // Voice mode closes on this limit, so words the browser heard would go nowhere: they are screened first.
      const checked = recognized ? await tutorRef.current.screenSpoken(recognized, user) : null;
      if (s.turn !== turn) return;
      if (checked?.crisis) { setHeard(recognized); setSent(recognized); giveCrisis(checked.answer, turn); return; }
      window.dispatchEvent(new CustomEvent(LIMIT_EVENT, { detail: written.limit }));
      end();
      return;
    }
    // When the Whisper path can't write this turn down, the browser's own recognition did (or nothing did, and
    // the student is told why in one line).
    let fallback = written?.fallback ? listenFallback(written.fallback, Boolean(recognized)) : null;
    if (fallback?.note) setNote(fallback.note);
    // Over this month's cap with no browser recognition to take over: every turn would say nothing, so say why.
    if (!fallback && s.whisperLimited && !recognized) fallback = listenFallback('limit', false);
    const text = (typeof written === 'string' ? written || recognized : recognized || '').trim();
    if (!text) {
      if (fallback?.error) { setError(fallback.error); listen(); return; }
      listen('missed');
      return;
    }
    setHeard(text);
    setSent(text);
    if (await quizTurn(text, turn)) return;
    if (s.turn !== turn) return;
    const result = await tutorRef.current.sendVoice(text);
    if (s.turn !== turn) return;
    if (!result?.ok) {
      // A plan limit: voice mode closes so the upgrade window shows over the chat.
      if (result?.status === 402) { end(); return; }
      setError(result?.message || 'Cordia could not answer that yet.');
      listen();
      return;
    }
    if (isCrisisSpoken(result.answer, result.crisis)) { giveCrisis(result.answer, turn); return; }
    if (result.quiz && await beginQuiz(result.quiz, text, turn)) return;
    if (s.turn !== turn) return;
    speak(result.answer, turn, { trip: result.trip });
  }, [beginQuiz, end, giveCrisis, go, listen, quizTurn, speak, stopRecognition, stopRecorder, transcribe]);
  // The turn is one hold to its end, also when voice mode is closed meanwhile: its words are still written down and screened, and
  // no page opens before that (lib/crisisStay.mjs).
  const finishTurn = useCallback(() => whileScreening(takeTurn()), [takeTurn]);

  // Talking over the Tutor, a tap or Space: the voice stops at once and Cordia listens. While listening, a tap
  // after the student has talked sends the turn without waiting for the silence.
  const interrupt = useCallback(() => {
    const s = live.current;
    if (s.closed) return;
    // After a crisis reply nothing listens until the student taps: a tap while it is spoken stops the voice (the card stays),
    // a tap while it rests turns the microphone back on.
    if (s.crisisRest && s.phase === 'speaking') rest();
    else if (s.crisisRest && s.phase === 'resting') s.resume?.();
    else if (s.phase === 'speaking') {
      s.turn += 1;
      stopSpeaking();
      listen('stopped');
    } else if (s.phase === 'listening' && (s.heardAt !== null || s.vad?.talking)) {
      finishTurn();
    }
  }, [finishTurn, listen, rest, stopSpeaking]);

  const frame = useCallback(() => {
    const s = live.current;
    if (!s.analyser) return;
    s.analyser.getByteTimeDomainData(s.samples);
    const level = levelFrom(s.samples);
    const now = Date.now();
    meterRef.current?.style.setProperty('--voice-level', Math.min(1, level * 6).toFixed(3));
    if (s.phase === 'listening') {
      const event = s.vad.step(level, now);
      if (event === 'start') { s.heardAt = now; setCue(''); holdTurn(); }
      if (event === 'end') s.finishTurn();
      else if (s.heardAt === null && now - s.turnStart > IDLE_RESTART_MS) {
        s.turnStart = now;
        stopRecorder(false).then(() => { if (s.phase === 'listening' && !s.closed) startRecorder(); });
      } else if (s.heardAt !== null && now - s.heardAt > MAX_TURN_MS) s.finishTurn();
    } else if (s.phase === 'speaking' && s.barge.step(level, now)) {
      heardStudent();
      s.interrupt();
    }
  }, [startRecorder, stopRecorder]);

  live.current.finishTurn = finishTurn;
  live.current.interrupt = interrupt;
  live.current.startRecognition = startRecognition;

  // duringReply: the student turned the microphone back on while a reply is on its way or being spoken. The reply goes on;
  // the microphone opens beside it and listening starts when it ends, as usual.
  const start = useCallback(async ({ duringReply = false } = {}) => {
    const s = live.current;
    s.muted = false;
    setMuted(false);
    setNote(line => (line === MIC_AGAIN_NOTE ? '' : line));
    const mic = ++s.mic;
    s.opening = true;
    s.nextCue = '';
    if (!duringReply) {
      s.closed = false;
      s.crisisRest = false;
      setCrisis('');
      s.turn += 1;
      setProblem('');
      setNote('');
      setError('');
      go('starting');
    }
    const fail = why => {
      s.opening = false;
      // The reply on its way is never dropped for this (it may be the crisis reply, or words not screened yet): it goes on
      // with the microphone off, and the student is told in one line.
      if (s.phase === 'thinking' || s.phase === 'speaking') { s.muted = true; setMuted(true); setNote(MIC_AGAIN_NOTE); return; }
      setProblem(why);
      go('blocked');
    };
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    s.type = recordingType(type => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));
    if (!navigator.mediaDevices?.getUserMedia || (!s.type && !Recognition)) { fail('unsupported'); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (failure) {
      if (s.mic === mic && !s.closed) fail(micProblem(failure));
      return;
    }
    if (s.mic !== mic || s.closed) { stream.getTracks().forEach(track => track.stop()); return; }
    s.opening = false;
    s.stream = stream;
    setMicOn(true);
    const Context = window.AudioContext || window.webkitAudioContext;
    if (Context) {
      try {
        s.context = new Context();
        const analyser = s.context.createAnalyser();
        analyser.fftSize = 1024;
        s.context.createMediaStreamSource(stream).connect(analyser);
        s.analyser = analyser;
        s.samples = new Uint8Array(analyser.fftSize);
        s.context.resume?.().catch(() => {});
      } catch { s.analyser = null; }
    }
    s.vad = createTurnDetector();
    s.barge = createBargeIn();
    clearInterval(s.timer);
    s.timer = setInterval(frame, FRAME_MS);
    // Pro and trial accounts with voice characters left hear the cloud voice; everyone else the browser's.
    apiFetch('/billing/status').then(status => { s.voice.allow(cloudVoiceAllowed(status)); });
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.getVoices(); // loads the list early
    if (s.phase === 'starting') { const nextCue = s.nextCue; s.nextCue = ''; listen(nextCue); } // during a reply, speak() listens when it ends
  }, [frame, go, listen]);
  live.current.resume = start;

  // The microphone button. A crisis reply and the rest after it are not its business: see the top of this file.
  const toggleMic = useCallback(() => {
    const s = live.current;
    if (s.closed || s.crisisRest) return;
    if (s.muted) { start({ duringReply: s.phase === 'thinking' || s.phase === 'speaking' }); return; }
    if (!s.stream && !s.opening) return;
    s.muted = true;
    setMuted(true);
    micOff();
    if (s.phase === 'thinking' || s.phase === 'speaking') return;
    s.turn += 1;
    setHeard('');
    setCue('');
    go('muted');
  }, [go, micOff, start]);

  // Leaving the page (or the chat) turns everything off without closing anything else.
  useEffect(() => () => {
    const s = live.current;
    s.closed = true;
    s.turn += 1;
    turnOver();
    stopSpeaking();
    clearInterval(s.timer);
    try { s.recognition?.recognition.abort(); } catch { /* already stopped */ }
    if (s.recorder?.recorder.state !== 'inactive') { try { s.recorder?.recorder.stop(); } catch { /* already stopped */ } }
    s.stream?.getTracks().forEach(track => track.stop());
    s.context?.close().catch(() => {});
  }, [stopSpeaking]);

  return { phase, heard, sent, said, cue, note, error, problem, micOn, muted, quiz, crisis, travelling, meterRef, start, interrupt, toggleMic, end };
}

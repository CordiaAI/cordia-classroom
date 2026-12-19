// Voice mode's spoken quiz (lib/useVoiceMode.js, backend routers/voice_quiz.py): "quiz me on X" said in voice mode is
// asked out loud and never leaves voice mode. Kept pure so it can be tested in Node (web/tests/voice-quiz.test.mjs).
//   1. quizTarget(reply): the Tutor's reply to "quiz me on X" opens the Quiz on a guide (action navigate, pane quiz).
//      In voice mode that reply starts the spoken quiz on that guide instead of walking Cordia's cursor to a page.
//   2. The state machine: asking -> awaiting (the student answers) -> next question ... -> offer ("want a summary?")
//      -> done. "stop" ends at any time and still offers the summary.
//   3. spokenIntent(text, phase): what a spoken turn means while a quiz is running. Only a whole short phrase is a
//      command, so an answer that happens to contain "stop" or "skip" is still an answer.
// Every spoken turn, a command or an answer, is sent to POST /tutor/voice-quiz/turn, which crisis-screens it first.

import { crisisReply, forScreen } from './tutorCrisis.mjs';

export const QUIZ_COUNT = 8;

// The guide a reply opens the Quiz on, or null for any other reply (Learn, Flashcards, a page, an answer).
export function quizTarget(reply) {
  if (!reply || reply.action !== 'navigate') return null;
  const pane = reply.pane;
  if (pane?.tool !== 'quiz' || !pane.guide_id) return null;
  return { guideId: String(pane.guide_id), title: String(pane.title || reply.guide?.title || '') };
}

const STOP = /^(?:(?:ok(?:ay)?|please|um|uh)[, ]+)*(?:stop|quit|end|exit|cancel|finish|stop the quiz|end the quiz|quit the quiz|stop quizzing(?: me)?|that'?s enough|i'?m done|i am done|we'?re done|enough)(?:[, ]+(?:please|now|the quiz|quiz|thanks|thank you))*$/;
const SKIP = /^(?:(?:ok(?:ay)?|please)[, ]+)*(?:skip(?: it| this| this one| that| the question| this question)?|pass|next(?: question| one)?|move on|go on)(?:[, ]+please)?$/;
const REPEAT = /^(?:(?:ok(?:ay)?|please)[, ]+)*(?:repeat(?: that| it| the question| the question please| that please)?|say (?:that|it) again|(?:can|could) you (?:repeat|say) (?:that|it|the question)(?: again)?|what was (?:the|that) question|again|one more time)(?:[, ]+please)?$/;
const YES = /^(?:(?:ok(?:ay)?|um)[, ]+)*(?:yes|yeah|yep|yup|sure|please|ok(?:ay)?|go ahead|summary|a summary|yes please|sure thing|that would be (?:great|nice|good)|sounds good)(?:[, ]+(?:please|thanks|thank you))*$/;
const NO = /^(?:(?:ok(?:ay)?|um)[, ]+)*(?:no|nope|nah|not now|no thanks|no thank you|that'?s (?:ok|okay|fine|all)|i'?m good|i'?m fine|all good)(?:[, ]+(?:thanks|thank you))*$/;

const normal = text => String(text || '').toLowerCase().replace(/[.!?;:]+/g, ' ').replace(/[^a-z0-9', ]+/g, ' ').replace(/\s+/g, ' ').trim();

// 'stop' | 'skip' | 'repeat' | 'yes' | 'no' | 'answer'. yes and no only count after the quiz offered a summary.
export function spokenIntent(text, phase = 'awaiting') {
  const said = normal(text);
  if (!said) return 'answer';
  if (STOP.test(said)) return 'stop';
  if (phase === 'offer') {
    if (YES.test(said)) return 'yes';
    if (NO.test(said)) return 'no';
    return 'other';
  }
  if (SKIP.test(said)) return 'skip';
  if (REPEAT.test(said)) return 'repeat';
  return 'answer';
}

// ---- The state machine ----

// order: the concepts to ask, in the order the server chose. phase: awaiting | offer | done.
export function startQuiz({ guideId, title = '', order }) {
  const list = Array.isArray(order) ? order.filter(Number.isInteger) : [];
  return { guideId: String(guideId), title, order: list, total: list.length, index: 0, results: [], phase: list.length ? 'awaiting' : 'done', verdict: '' };
}

export const currentConcept = state => (state.phase === 'awaiting' ? state.order[state.index] ?? null : null);
export const nextConcept = state => state.order[state.index + 1] ?? null;
export const questionNumber = state => Math.min(state.index + 1, state.total);

const verdictOf = credit => (credit >= 1 ? 'right' : credit > 0 ? 'partial' : 'wrong');

// Events: { type: 'graded', credit } (an answer was marked), { type: 'skipped' }, { type: 'stop' },
// { type: 'summary' } (the summary was read), { type: 'decline' } (no summary wanted), { type: 'repeat' } (nothing changes).
export function advance(state, event) {
  if (state.phase === 'done') return state;
  if (event.type === 'graded' || event.type === 'skipped') {
    if (state.phase !== 'awaiting') return state;
    const credit = event.type === 'skipped' ? 0 : Number(event.credit) || 0;
    const concept = state.order[state.index];
    const results = [...state.results, { concept, credit }];
    const index = state.index + 1;
    return { ...state, results, index, verdict: verdictOf(credit), phase: index >= state.total ? 'offer' : 'awaiting' };
  }
  if (event.type === 'stop') {
    // Stopping with nothing answered has nothing to summarise; otherwise the summary is offered once.
    if (state.phase === 'offer' || !state.results.length) return { ...state, phase: 'done', verdict: '' };
    return { ...state, phase: 'offer', verdict: '' };
  }
  if (event.type === 'summary' || event.type === 'decline') return { ...state, phase: 'done', verdict: '' };
  return state;
}

export const score = state => ({
  right: state.results.filter(item => item.credit >= 1).length,
  partial: state.results.filter(item => item.credit > 0 && item.credit < 1).length,
  answered: state.results.length,
  total: state.total,
});

// The request body for a spoken turn (POST /tutor/voice-quiz/turn): what the student said, which question it is for,
// and what comes next, so the server marks it, saves both sides and says the next question.
export function turnBody(state, kind, heard) {
  return {
    guide_id: state.guideId,
    kind,
    heard,
    concept: currentConcept(state),
    next_concept: nextConcept(state),
    number: questionNumber(state),
    total: state.total,
    results: state.results,
  };
}

// The event a turn's kind causes once the server has answered.
export function eventFor(kind, credit) {
  if (kind === 'answer') return { type: 'graded', credit };
  if (kind === 'skip') return { type: 'skipped' };
  return { type: kind };
}

// Under the voice view's state line: "Question 3 of 8" while a question waits, else ''.
export function progressLine(state) {
  if (!state || state.phase !== 'awaiting') return '';
  return `Question ${questionNumber(state)} of ${state.total}`;
}

export const VERDICT_LABEL = { right: 'Right', partial: 'Partly right', wrong: 'Not quite' };

// A quiz turn the server did not answer (a limit, a timeout, an error, no connection): the student's words were not screened
// there, so they are screened here before anything else happens, with the screen alone (POST /tutor/crisis-screen, which POST
// /chat's screen backs). Resolves to { next: 'crisis', reply } (show the 988 card, mic off), { next: 'retry' } (not a crisis:
// say so and listen again) or { next: 'tutor' } (the screen could not be reached: send the words through the normal Tutor
// voice path, which POST /chat screens). It never resolves to "just listen again" for words nothing has screened.
export async function screenAfterQuizFailure(apiFetch, text) {
  try {
    const verdict = await apiFetch('/tutor/crisis-screen', { method: 'POST', quiet: true, quietLimit: true, timeoutMs: 15000, body: JSON.stringify({ question: forScreen(text) }) });
    const reply = crisisReply(verdict);
    if (reply) return { next: 'crisis', reply };
    if (verdict && verdict.crisis === false) return { next: 'retry' };
  } catch { /* unreachable: the Tutor path screens it */ }
  return { next: 'tutor' };
}

import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { advance, createSession, currentCard, firstAttempts, progress, recordResults, sinceLastAsked } from '../lib/retainEngine.mjs';
import { LEARN_LADDER_V2 } from '../lib/featureFlags';
import { logAnswer } from '../lib/learningEvents';
import { Repeat } from 'lucide-react';
import SessionFinish from './SessionFinish';
import { PrintQuizButton } from './PrintQuizSheet';
import { AgentTargetPrefix, FillCard, MatchingCard, McCard, WrittenCard } from './RetainCards';
import { rememberRetainMisses } from '../lib/userStore';
import { conceptAnswer } from '../lib/retainEngine.mjs';
import { walkthroughEvent } from '../lib/walkthrough';
import { usePaneProgress, useToolPane } from '../lib/toolPaneContext';

// Retain: every idea is asked once in its best-fitting format. A miss must then be answered
// right two more times, a few questions apart, before it clears. The score is first-try only.
// mode: how the answers are logged ('quiz', or 'check' for a new guide's Check yourself).
// resume: a session saved by onProgress ({ session, answered, startedAt }) to pick up again after a
// refresh. onProgress gets that snapshot after every answer, and null once the quiz is finished.
// retry: a prebuilt session ("Retry my misses", lib/submitQuiz.mjs); it isn't submitted again, onRetryDone gets it.
export default function QuizMode({ questions, cards, types, guideId, onRestart, onDone, doneLabel, mode = 'quiz', resume = null, onProgress, retry = null, onRetryDone, onboarding = false }) {
  // A card already answered when the page was left moves on, so it isn't counted twice.
  // LEARN_LADDER_V2: a miss comes back 6-10 questions later instead of 3.
  const [session, setSession] = useState(() => (resume ? (resume.answered ? advance(resume.session) : resume.session) : retry || createSession(questions, cards, types, { ladder: LEARN_LADDER_V2, onboarding })));
  const [answered, setAnswered] = useState(false);
  const [score, setScore] = useState(null);
  const [saving, setSaving] = useState(false);
  const [startedAt] = useState(() => resume?.startedAt || Date.now());
  const card = currentCard(session);
  const stats = progress(session);
  // In the chat's tool pane, its header shows how many are cleared (lib/toolPaneContext.js).
  const inPane = Boolean(useToolPane());
  usePaneProgress(card ? { label: `${stats.cleared} of ${stats.total} cleared`, done: stats.cleared, total: stats.total } : null);

  useEffect(() => {
    onProgress?.(card ? { session, answered, startedAt } : null);
  }, [session, answered]);
  // Left on the very last answer: the score is saved now.
  useEffect(() => { if (resume && !card) finish(session); }, []);

  function onResult(results) {
    const shown = currentCard(session);
    results.forEach(item => logAnswer({
      guideId, question: questions[item.concept]?.question, mode, type: shown?.type, credit: item.credit,
      confidence: item.confidence, timing: item.timing, answerChars: item.answerChars, nOptions: item.nOptions,
      // The ladder's owner-only study fields: first try or retry, and questions since it was last asked.
      detail: LEARN_LADDER_V2 ? { first_try: !shown?.reask, gap: sinceLastAsked(session, item.concept) } : null,
    }));
    setSession(current => recordResults(current, currentCard(current), results));
    setAnswered(true);
  }

  async function onNext() {
    const next = advance(session);
    setSession(next);
    setAnswered(false);
    if (!currentCard(next)) await finish(next);
  }

  async function finish(next) {
    if (retry) { onRetryDone?.(next); return; }
    // First-try misses come back in the guide's Study now; ones the student was sure of come first.
    const misses = firstAttempts(next).filter(item => item.credit < 1)
      .map(item => ({ question: questions[item.concept]?.question || '', answer: conceptAnswer(questions[item.concept]), ...(item.confidence === 'sure' ? { sure: true } : {}) }))
      .filter(item => item.question && item.answer)
      .sort((a, b) => Number(Boolean(b.sure)) - Number(Boolean(a.sure)));
    const cleared = firstAttempts(next).filter(item => item.credit === 1).map(item => questions[item.concept]?.question).filter(Boolean);
    rememberRetainMisses(guideId, misses, { cleared });
    walkthroughEvent('quiz-done');
    setSaving(true);
    const data = await apiFetch(`/quiz/${guideId}/submit`, {
      method: 'POST',
      body: JSON.stringify({ attempts: firstAttempts(next) }),
    });
    setSaving(false);
    setScore(typeof data?.score === 'number' ? data : { error: data?.detail || 'Your score could not be saved.' });
  }

  // A written answer that can't be checked right now is asked as multiple choice instead.
  function switchType(type) {
    setSession(current => ({
      ...current,
      queue: current.queue.map((item, index) => (index === current.position ? { ...item, type, id: current.nextId } : item)),
      nextId: current.nextId + 1,
    }));
  }

  if (!card && retry) return null;
  if (!card) {
    const finalStats = progress(session);
    const accuracy = score?.score ?? Math.round((finalStats.firstTryRight / Math.max(1, finalStats.total)) * 100);
    const sureMisses = firstAttempts(session).filter(item => item.credit < 1 && item.confidence === 'sure').length;
    return (
      <SessionFinish guideId={guideId} cards={finalStats.total} accuracy={accuracy} minutes={(Date.now() - startedAt) / 60000} kind="quiz" onRestart={onRestart} onDone={onDone} doneSpot="quiz-done" doneLabel={doneLabel}>
        {saving && <span className="c-meta" role="status">Saving…</span>}
        {score?.error && <p className="retain-action-error" role="alert">{score.error}</p>}
        {mode === 'quiz' && <PrintQuizButton guideId={guideId} />}
        {sureMisses > 0 && <p className="c-meta finish-sure">{sureMisses === 1 ? 'One answer you were sure of was wrong.' : `${sureMisses} answers you were sure of were wrong.`} Those come back first in Study now, so they stick.</p>}
      </SessionFinish>
    );
  }

  const props = { card, guideId, onResult, onNext };
  return (
    <div className="c-card quiz-question-card">
      {/* In the chat's tool pane its header counts and shows the bar; the repeats still show here. */}
      {(!inPane || stats.toClear > 0) && (
      <div className="quiz-progress">
        {!inPane && <div className="c-bar" role="progressbar" aria-label="Cleared" aria-valuemin={0} aria-valuemax={stats.total} aria-valuenow={stats.cleared}><span style={{ width: Math.round((stats.cleared / Math.max(1, stats.total)) * 100) + '%' }} /></div>}
        {!inPane && <span className="c-meta">{stats.cleared} / {stats.total}</span>}
        {stats.toClear > 0 && <span className="c-meta quiz-repeat"><Repeat size={16} strokeWidth={1.75} aria-hidden="true" />{stats.toClear}</span>}
      </div>
      )}
      {card.reask && !answered && (
        <div className="quiz-reask"><Repeat size={20} strokeWidth={1.75} aria-hidden="true" />Repeat · {session.concepts[card.concepts[0]].needs} left</div>
      )}
      {/* Cordia's cursor names the answer controls quiz.choice:<n>, quiz.sure:<level>, quiz.next (web/lib/agentTargets.mjs). */}
      <AgentTargetPrefix.Provider value="quiz">
      {card.type === 'matching' && <MatchingCard key={card.id} {...props} questions={questions} />}
      {card.type === 'fill' && <FillCard key={card.id} {...props} question={questions[card.concepts[0]]} />}
      {card.type === 'written' && <WrittenCard key={card.id} {...props} question={questions[card.concepts[0]]} onSwitch={switchType} />}
      {card.type === 'mc' && <McCard key={card.id} {...props} question={questions[card.concepts[0]]} />}
      </AgentTargetPrefix.Provider>
    </div>
  );
}

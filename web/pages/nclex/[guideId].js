import { useState, useEffect } from 'react';
import { LoadingArea, Reveal, useLoadGate } from '../../components/CordiaLoader';
import { useRouter } from 'next/router';
import { goBack } from '../../lib/navBack.mjs';
import { apiFetch } from '../../lib/api';
import { useRequireAuth } from '../../lib/auth';
import { ArrowLeft } from 'lucide-react';
import NCLEXQuizMode from '../../components/NCLEXQuizMode';
import { clearResume, readResume, writeResume } from '../../lib/resume';

export default function NCLEXPage() {
  const router = useRouter();
  const { guideId } = router.query;
  const { ready } = useRequireAuth();
  const [questions, setQuestions] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // A set left mid-way (a refresh): the same questions again, at the same place, without writing new ones.
  const [resumed, setResumed] = useState(null);
  const gate = useLoadGate(!loading);

  useEffect(() => {
    if (ready && guideId) loadNCLEX();
  }, [ready, guideId]);

  async function loadNCLEX() {
    setLoading(true);
    setError('');
    const pending = readResume('nclex', guideId);
    if (pending?.questions?.length && pending.quiz) {
      setQuestions(pending.questions);
      setResumed(pending.quiz);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch('/nclex/' + guideId + '/generate');
      if (data?.questions?.length) {
        setQuestions(data.questions);
      } else {
        setError('NCLEX questions could not be written for this guide.');
      }
    } catch {
      setError('Failed to load NCLEX questions.');
    }
    setLoading(false);
  }

  const head = (
    <header className="c-page-head">
      <div className="c-row">
        <button type="button" className="c-icon-btn" onClick={() => goBack(router, '/guide/' + guideId)} aria-label="Back to guide" data-agent-target="nclex.back"><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        <h1 className="c-title">NCLEX</h1>
      </div>
    </header>
  );

  if (loading || gate === 'waiting' || gate === 'loader') return <LoadingArea phase={gate === 'waiting' ? 'waiting' : 'loader'} label="Writing questions" />;

  if (error) {
    return (
      <div className="c-page">
        {head}
        <p className="retain-action-error" role="alert">{error}</p>
        <button type="button" className="c-btn c-btn--primary" onClick={loadNCLEX} data-agent-target="nclex.retry">Retry</button>
      </div>
    );
  }

  return (
    <Reveal phase={gate}>
    <div className="c-page">
      {head}
      <NCLEXQuizMode
        questions={questions}
        guideId={guideId}
        resume={resumed}
        onProgress={snapshot => (snapshot ? writeResume('nclex', guideId, { questions, quiz: snapshot }) : clearResume('nclex', guideId))}
      />
    </div>
    </Reveal>
  );
}

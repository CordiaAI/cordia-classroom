// The supportive reply a grading or check page shows when the student's typed answer was a crisis message (hotfix C2:
// POST /practice/grade, /quiz/{id}/grade, /study-aids/check answer { crisis: true, reply } instead of a grade). It reads
// as a normal message from the Tutor, never as a wrong answer: no red, no "Not quite", no grade. The text is the server's
// (lib/tutorCrisis.mjs crisisReply); this component only shows it.
export default function CrisisReply({ text }) {
  if (!text) return null;
  return (
    <p className="crisis-reply" role="status" style={{
      margin: '12px 0 0', padding: '12px 16px', border: '1px solid var(--border-subtle)', borderRadius: 16,
      background: 'var(--surface-card)', color: 'var(--ink)', font: '400 1rem/1.5 var(--font-sans)', textAlign: 'left',
    }}>{text}</p>
  );
}

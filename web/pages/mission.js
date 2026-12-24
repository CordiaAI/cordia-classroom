import PublicPage from '../components/PublicPage';

const MISSION_FAQ = [
  {
    question: 'Is Cordia Classroom related to Cordia Home School?',
    answer: "No. Cordia Classroom (classroom.cordiaai.io) is an AI study app for college students and isn't affiliated with Cordia Home School or other companies named Cordia.",
  },
];

export default function MissionPage() {

  const features = [
    {
      title: 'Instant extraction',
      description: 'Open your course material, click the Cordia Classroom icon, and use the side panel to make a study guide from the page or ask the Tutor about it. Cordia keeps the source attached to what it creates.',
    },
    {
      title: 'NCLEX question generation',
      subtitle: 'For nursing students',
      description: 'Cordia Classroom turns the material you are learning into NCLEX-style questions, so nursing students can practice in the same format as their exams in a couple of clicks.',
    },
    {
      title: 'Your class material first, never the web',
      description: 'When you ask a general AI chatbot for a study guide, its questions and answers often come from somewhere other than your class. Cordia Classroom never searches the web. Study guides are written from the material you add. The Tutor also looks to your material first, and is told to say when it goes beyond it.',
    },
    {
      title: 'The Tutor in two places',
      description: 'Ask the Tutor on the Cordia website or in the Chrome side panel. On the website it can use your guides, lectures and notes. In the side panel it answers from the page you had open when you first asked or made a guide. Each keeps its own conversation.',
    },
    {
      title: 'The cost',
      description: 'Start free with 3 study guides, 10 tutor prompts and 5 Explain views each month. Pro is $4.99 a month and Academic Weapon is $9.99 a month. Try Academic Weapon free for 7 days with no card; the trial never turns into a charge on its own.',
    },
    {
      title: 'Users are "cofounders"',
      description: 'Got a new recommendation or said something along the lines of "I wish it would do this?" Send feedback! Our goal is to get your recommendation ASAP! This is a college study platform made for the people.',
    },
  ];

  return (
    <PublicPage path="/mission" faq={MISSION_FAQ}>
    <div className="fade-in mission-page" style={{ width: 'min(var(--page-max), 100%)', margin: '0 auto' }}>
      <h1 style={{ marginBottom: 4 }}>Features and mission</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 15, marginBottom: 28, lineHeight: 1.5 }}>
        Cordia Classroom was built by a college student, for college students. Our mission is to make studying smarter, faster, and more accessible for every student — regardless of major or learning style.
      </p>

      <div id="features" style={{ display: 'flex', flexDirection: 'column', gap: 16, scrollMarginTop: 80 }}>
        {features.map((f, i) => (
          <div key={i} style={{
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
            padding: '20px 24px',
          }}>
            <h2 style={{ marginBottom: 4, color: 'var(--text-primary)' }}>
              {f.title}
            </h2>
            {f.subtitle && (
              <span style={{ fontSize: 13, color: 'var(--muted)', fontWeight: 600 }}>
                {f.subtitle}
              </span>
            )}
            <p style={{ color: 'var(--text-secondary)', fontSize: 15, lineHeight: 1.5, marginTop: 8 }}>
              {f.description}
            </p>
          </div>
        ))}
      </div>
      <p style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 15, marginTop: 24, fontStyle: 'italic' }}>
        Founder - Jackson Laughlin
      </p>
    </div>
    </PublicPage>
  );
}

import PublicPage from '../components/PublicPage';

export default function PrivacyPolicy() {
  return (
    <PublicPage path="/privacy">
      <div className="c-card public-doc" style={{
        maxWidth: '800px',
        margin: '0 auto',
        padding: '40px clamp(20px, 5vw, 48px)',
        fontFamily: 'var(--font-sans)',
        color: 'var(--text-secondary)',
        lineHeight: '1.8',
      }}>
        <h1 style={{ fontSize: '2rem', fontWeight: '700', color: 'var(--text-primary)', marginBottom: '8px' }}>
          Privacy Policy
        </h1>
        <p style={{ color: 'var(--text-muted)', marginBottom: '40px', fontSize: 'var(--fs-13)' }}>
          Effective Date: February 25, 2026 &nbsp;|&nbsp; Last Updated: December 30, 2026
        </p>

        <p style={{ marginBottom: '32px' }}>
          Cordia Classroom ("we," "our," or "us") is committed to protecting your privacy. This Privacy Policy
          explains how we collect, use, disclose, and safeguard your information when you use the Cordia Classroom
          Chrome extension and web platform (collectively, the "Service"). Please read this policy carefully.
          By using the Service, you agree to the practices described herein.
        </p>

        <Section title="1. Information We Collect">
          <p><strong style={{ color: 'var(--text-primary)' }}>a. Account Information</strong></p>
          <p>When you create an account, we collect your email address and a hashed password, or your Google sign-in, or your phone number if you sign in with a texted code. We do not store plaintext passwords. Your phone number is used only to sign you in; sign-in codes are sent by our authentication provider's SMS service, and we do not send marketing texts.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>b. Page Content</strong></p>
          <p>When you ask the Chrome side panel to capture a page, bounded visible study content is transmitted to our servers for AI processing. The most recent normalized capture, page title, and source URL are stored in your private Tutor session so the same Tutor can continue in Cordia Classroom. A capture may also be retained as study material when you choose to save it.</p>
          <p>If you connect a Canvas calendar feed, its private feed link is stored with your Classroom account so deadlines can reconnect automatically. It is used only by authenticated Classroom calendar routes, is never returned to the browser after saving, and is deleted when you disconnect the calendar.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>c. Generated Study Materials</strong></p>
          <p>Study guides, notes, and flashcards you generate are stored in our database associated with your account so you can access them through the platform.</p>
          <p>When you make a guide from a PDF or slides, we keep the text of each page or slide so you can see it beside your guide. We do not keep the original file. Only you can see this text: sharing the guide does not share it. It is included in Download my data, and it is deleted when you delete the guide or your account.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>d. Usage Data</strong></p>
          <p>We count monthly study builds, Tutor prompts, recording minutes and other AI actions per account to enforce plan limits, and we keep a study log (minutes, cards and streaks) to show your progress. We use Vercel Web Analytics and Speed Insights, which record anonymous page views and page-load performance without cookies or cross-site tracking.</p>
          <p>When the web app hits an error, the error message, page path and code location are logged so we can fix it; your study content is not included. We do not collect your browsing history.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>e. Lecture Recordings</strong></p>
          <p>If you record a lecture, audio from your microphone is sent in short pieces to our servers and to our speech-to-text provider to make a transcript. The transcript, the notes and to-dos made from it, and the audio pieces are stored with your account until you delete the lecture or your account. You are responsible for having permission to record (see our Terms of Service).</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>f. Canvas Connection</strong></p>
          <p>If you connect Canvas with an access token, we store the token encrypted and use it only to read what the features need: your course list, the courses you choose to bring in (name, code, term, syllabus topics and module titles), their assignment titles, due dates and whether you turned each one in, and the list of course files. A file is downloaded only when you choose it. When you open a class’s Grades tab, we read your own scores and current grade for that class to show what upcoming work would take; they are shown to you and not stored. We do not read rosters, other students’ information, submission contents or messages. Each request to Canvas is recorded in an activity log you can see in Settings. Disconnecting deletes the token and the Canvas data we stored; you can also delete the token in Canvas.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>g. Sets Shared With a Class</strong></p>
          <p>If you choose to share a study set with a class, classmates who joined that class can see and copy its title, questions and flashcards (never your private notes). Shared sets are anonymous unless you turn on "Show my first name". Classmates may report a set, and instructors may turn sharing off for their course. You can make a set private again at any time.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>h. Profile and Feedback</strong></p>
          <p>We store the name, school, level and major you give us, your study preferences, and any feedback you send.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>i. Payment Information</strong></p>
          <p>Payments are processed by Stripe. We do not collect or store your full credit card number, card verification code, or bank account details. Stripe provides us with a customer identifier and subscription status. Stripe's privacy policy governs their handling of your payment data and can be found at stripe.com/privacy.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>j. Tutor Chats and Memory</strong></p>
          <p>When you use the Tutor on the Cordia Classroom website, your questions and its replies are saved with your account so you can pick up where you left off: your current chat (its latest 60 messages) and up to 30 earlier chats, with the oldest removed after that. Opening the Tutor starts a new chat and moves the previous one to your earlier chats. A chat keeps the name of the guide, note, file or page you asked about (and a page's web address), not its text. In the Chrome side panel, the conversation stays in the panel and is not saved to your account.</p>
          <p>When a question you send the Tutor, on the website or in the side panel, says something lasting about you as a learner, such as a goal, a course or an interest, our AI provider picks out up to three short facts and we save them. It is instructed to leave out health, relationship, contact, money and location details. You can see these facts in Settings › Tutor under "What Cordia remembers", along with any your Cordia Assistant keeps if you have linked it. Help me remember uses them, and may use short passages from your earlier Tutor chats, to make memory tricks.</p>
          <p>To answer you, the Tutor sends your question, the material you chose, your last few messages (in the side panel, the conversation shown there) and anything it reads from an app you turned on for the Tutor to our AI provider listed in section 3. Memory facts are not sent with Tutor answers. Your Tutor chats and memory are not shown to instructors, classmates or other users.</p>
          <p>Tutor chats and memory are kept until you delete them or your account; they do not expire on their own. To delete a saved chat, choose the trash icon next to it under Past chats. To delete memory, choose Forget next to a fact in Settings › Tutor, or Clear all to delete every fact (one that came from your Cordia Assistant is deleted there too). Download my data, in Settings › Account, gives you your Tutor chats and memory in one file with the rest of your study data. Deleting your account deletes all of them.</p>

          <p style={{ marginTop: '16px' }}><strong style={{ color: 'var(--text-primary)' }}>k. How You Found Us</strong></p>
          <p>When you open one of our public pages, a shared study guide or a classroom invite while signed out, your browser stores a short note of how you got there. For your first visit and your latest one from a source we can name, the note holds:</p>
          <ul style={{ paddingLeft: '20px', marginTop: '8px' }}>
            <li>the kind of source, such as a search engine, an AI assistant, a social app, a school system, the Chrome Web Store, an ad, a shared guide or a classroom invite</li>
            <li>the service, if it is on our fixed list, such as Google, ChatGPT or Reddit</li>
            <li>which public page you opened</li>
            <li>when you opened it</li>
          </ul>
          <p style={{ marginTop: '8px' }}>For a shared guide or an invite it notes only that it was one, never which one. It does not hold the full address, the name of a site that isn't on our list, or other text from the link.</p>
          <p style={{ marginTop: '8px' }}>The note stays in your browser and is ignored once it is 30 days old. If you create an account before then, the note is sent to us when you finish signing up, with only the date of your first visit, saved with your account and removed from your browser. If you never create an account, we never receive it.</p>
          <p style={{ marginTop: '8px' }}>We use it to learn which sources bring students to Cordia and to decide what to improve. We do not use it to show you ads or to change what you see. We do not send it to analytics or advertising companies; it is stored in our database, which Supabase runs for us. We keep it for as long as you have your account, include it in Download my data, and delete it when you delete your account. If you answer “How did you hear about us?”, we keep that answer with your account in the same way.</p>
          <p style={{ marginTop: '8px' }}>For accounts created before December 30, 2026, the saved note may also hold the name of the site you came from and campaign text or a referral code from the link.</p>
        </Section>

        <Section title="2. How We Use Your Information">
          <p>We use the information we collect to:</p>
          <ul style={{ paddingLeft: '20px', marginTop: '8px' }}>
            <li>Provide, operate, and maintain the Service</li>
            <li>Generate AI-powered study materials from content you capture</li>
            <li>Authenticate your account and maintain your session</li>
            <li>Enforce free and paid plan usage limits</li>
            <li>Process subscription payments and manage billing</li>
            <li>Respond to support requests or inquiries</li>
            <li>Improve the reliability and performance of the Service</li>
          </ul>
          <p style={{ marginTop: '12px' }}>
            We do not use your content or personal data for advertising purposes, and we do not sell your data to third parties.
          </p>
        </Section>

        <Section title="3. How We Share Your Information">
          <p>We do not sell, trade, or rent your personal information to third parties. We may share data only in the following limited circumstances:</p>
          <ul style={{ paddingLeft: '20px', marginTop: '8px' }}>
            <li><strong style={{ color: 'var(--text-primary)' }}>Service Providers:</strong> We use trusted third-party providers to operate the Service. Anthropic (Claude) writes study guides, questions, flashcards, notes and Tutor replies and reads images, and receives the material and questions you send for that. Groq and OpenAI transcribe recorded lectures, and are our backup for writing and image reading when Anthropic isn't in use. Napkin AI draws diagrams and note covers and receives the text being illustrated. ElevenLabs turns the Tutor's replies into speech when you use voice mode: it receives one sentence of the Tutor's reply at a time, and without it your browser's own voice is used. Axiom stores our server logs for 30 days: request details such as the page path, result and timing, a shortened account code and error messages, never what you wrote or the material you captured. Supabase provides our database, file storage and sign-in, including sign-in emails and texted codes; Google handles the sign-in if you choose Google. Stripe processes payments. Vercel hosts the web app and provides anonymous analytics and performance measurements. Fly.io hosts our backend. If you connect Canvas, requests go to your school's Canvas (Instructure) site using your token. If you connect an app under Settings › Connectors (such as Google Calendar, Google Drive, Notion or Dropbox), Composio handles that connection and passes the requests and data for what you turn on between Cordia and that app; Apple Calendar instead subscribes to a calendar link. Material read from a connected app is sent to Anthropic when a feature you turned on needs it, such as making a study set from a file. If you turn on “Watch for date changes” for Gmail or Outlook, every 30 minutes we read your last two days of mail, keep only mail from your school's addresses that mentions schoolwork timing, and send that text to Anthropic to find a changed deadline. Only the change it finds is saved, never the message, and you accept or dismiss it on Today. Turn it off, or disconnect the app, at any time. These providers are contractually obligated to protect your data and may only use it to perform services on our behalf.</li>
            <li style={{ marginTop: '8px' }}><strong style={{ color: 'var(--text-primary)' }}>AI Apps You Connect:</strong> If you connect an AI app such as Claude, it receives the study material it requests for you, as described in section 6. You can disconnect it at any time.</li>
            <li style={{ marginTop: '8px' }}><strong style={{ color: 'var(--text-primary)' }}>Legal Requirements:</strong> We may disclose your information if required to do so by law, regulation, or valid legal process (e.g., a court order or subpoena).</li>
            <li style={{ marginTop: '8px' }}><strong style={{ color: 'var(--text-primary)' }}>Business Transfers:</strong> In the event of a merger, acquisition, or sale of all or a portion of our assets, your information may be transferred as part of that transaction. We will notify you of any such change via email or a prominent notice on our platform.</li>
          </ul>
        </Section>

        <Section title="4. Data Retention">
          <p>
            We retain your account information and generated study materials for as long as your account is active.
            The most recent bounded, normalized page capture and its source metadata are retained in your private Tutor
            session until a later capture replaces them or your account is deleted. Study material you choose to save is
            retained with your account. Recorded lecture audio, Tutor chats and memory, your study log, learning
            events and usage counts do not expire on their own: they are kept until you delete them or your account.
            Some things do expire: a Tutor chat you delete is removed for good after 30 days, the records of connected AI
            apps after 90 days and their answer receipts after 30, study-set requests from connected apps after 30 days,
            undo copies from merging study sets after 30 days, and our server logs after 30 days.
          </p>
          <p style={{ marginTop: '12px' }}>
            You can delete your account at any time in Settings → Account → Delete account. We then immediately delete
            your study materials, notes, lectures and recordings, flashcard photos, diagrams and covers, your own background,
            feedback and its screenshots, classes you own, progress, study log, shared sets, follows and friendships,
            notifications, your Canvas connection and everything we saved from it, and your Tutor chats and memory. We
            also disconnect every app you connected under Connectors, cancel a paid plan and delete your Stripe customer
            record (Stripe keeps invoices and payment records where the law requires it), and remove your login. Copies
            in our providers' encrypted backups expire within 30 days, except where retention is required by law. Posts
            others can see, such as a class's shared list, keep the material but no longer show who added it.
          </p>
          <p style={{ marginTop: '12px' }}>
            Flashcard photos and diagrams are stored at long web addresses that are not listed anywhere but that anyone
            who has the address can open, so a photo on a card you shared with a class can be opened by link. Do not add
            photos you would not want shared that way. Your lecture recordings, background and feedback screenshots are
            private.
          </p>
        </Section>

        <Section title="5. Chrome Extension — Data Practices">
          <p>The Cordia Classroom Chrome extension:</p>
          <ul style={{ paddingLeft: '20px', marginTop: '8px' }}>
            <li>Reads page content <strong style={{ color: 'var(--text-primary)' }}>only</strong> when you click Make guide, choose Make guide from selection, or ask the Tutor a question before you have made a guide; the Cordia Classroom website can also ask it to read a Quizlet set or YouTube transcript you add there</li>
            <li>Does not monitor or collect your browsing history. The title, source URL, and bounded page context are sent only for the page you choose to capture</li>
            <li>Does not transmit browser cookies, passwords, form credentials, or unrestricted browser history</li>
            <li>Stores your authentication token locally using Chrome's storage API so you remain logged in between sessions</li>
            <li>Sends extension data only to the <strong style={{ color: 'var(--text-primary)' }}>Cordia Classroom API</strong>; the service providers listed above may process that data to provide the requested feature</li>
          </ul>
        </Section>

        <Section id="connected-ai-apps" title="6. Connected AI Apps (Claude and Others)">
          {/* REVIEW: owner to review this section before it goes live. */}
          <p>
            You can connect Cordia Classroom to an AI app that supports the Model Context Protocol, such as Claude. Nothing is
            shared until you approve the connection on Cordia Classroom's consent page, which names the app and lists what it
            will be able to do.
          </p>
          <p style={{ marginTop: '12px' }}><strong style={{ color: 'var(--text-primary)' }}>What a connected app can access.</strong> Your
            study sets, notes, lecture transcripts and notes, flashcards, quiz and practice results, and study progress. When you
            ask it to, it can also record your answers, create study sets, add flashcards and save new notes to your Library.
            Course names that came from Canvas or a calendar feed are shown to it as "Course 1", "Course 2" and so on.</p>
          <p style={{ marginTop: '12px' }}><strong style={{ color: 'var(--text-primary)' }}>What it can't access.</strong> Data from
            Canvas or another learning management system (assignments, due dates, grades, announcements, rosters), your other
            connected accounts, your texting assistant, your payment details, or anyone else's account. It cannot delete anything
            or change your account, plan or settings.</p>
          <p style={{ marginTop: '12px' }}><strong style={{ color: 'var(--text-primary)' }}>Your conversations.</strong> Cordia Classroom
            does not store your conversations with the AI app. Our server receives only the requests the app sends to it (for
            example, a search or an answer to record) and keeps only what you ask it to save, like any other study material in
            your account. When you ask for a study set from text or a link, that text or link is kept until the set is made and
            deleted within a day after. What the AI app itself does with your conversation and with the material it reads from
            Cordia Classroom is governed by that app's own privacy policy.</p>
          <p style={{ marginTop: '12px' }}><strong style={{ color: 'var(--text-primary)' }}>Records we keep.</strong> For each request
            from a connected app we record which tool was used, whether it worked, an error code if it didn't, how long it took,
            which app sent it and when. We never record what you asked or what was returned. Only our administrators can see
            these records, and they are deleted after 90 days. To keep an answer from being counted twice, we keep a short
            receipt of each recorded answer for 30 days.</p>
          <p style={{ marginTop: '12px' }}><strong style={{ color: 'var(--text-primary)' }}>Turning it off.</strong> Choose Disconnect
            under Settings › Connectors › Connected AI apps. The app loses access immediately. You can also remove the connection
            in the AI app's own settings.</p>
        </Section>

        <Section title="7. Cookies and Local Storage">
          <p>
            The Cordia Classroom web platform uses browser local storage to maintain your authenticated session and
            to remember preferences such as your theme and drafts. We do not use third-party tracking cookies or
            advertising cookies. No cross-site tracking is performed.
          </p>
        </Section>

        <Section title="8. Security">
          <p>
            We implement industry-standard security measures to protect your data, including HTTPS encryption
            for all data in transit, hashed password storage, and access controls on our database. However,
            no method of transmission over the internet or electronic storage is 100% secure. We encourage
            you to use a strong, unique password for your account.
          </p>
        </Section>

        <Section title="9. Children's Privacy">
          <p>
            The Service is not directed to children under the age of 13. We do not knowingly collect personal
            information from children under 13. If you believe a child under 13 has provided us with personal
            information, please contact us and we will promptly delete it.
          </p>
        </Section>

        <Section title="10. Your Rights">
          <p>Depending on your jurisdiction, you may have the right to:</p>
          <ul style={{ paddingLeft: '20px', marginTop: '8px' }}>
            <li>Access the personal data we hold about you</li>
            <li>Request correction of inaccurate data</li>
            <li>Request deletion of your personal data</li>
            <li>Object to or restrict certain processing of your data</li>
            <li>Data portability (receive a copy of your data in a structured format)</li>
          </ul>
          <p style={{ marginTop: '12px' }}>
            You can delete your account yourself in Settings, download a copy of your data (Settings › Account › Download my data),
            export any study guide from its menu, and disconnect Canvas or a calendar feed at any time. The download is one file with
            your profile and settings, study guides, the page text of files you made guides from, notes, lectures, quiz and study history, Tutor chats and memory, Canvas
            courses and assignments, deadlines and study plans, follows and friendships, class memberships, feedback, plan
            and usage records, and a link to each file you stored (lecture audio, flashcard photos, your background, feedback
            screenshots). The file links work for 24 hours, for anyone who has the file link. It leaves out what is only a secret or a counter: your
            Canvas access token, your private calendar link, link codes, and the counters that limit requests; the file
            names each one. For anything else, contact us at the email address below.
          </p>
        </Section>

        <Section title="11. Third-Party Links">
          <p>
            The Service may contain links to third-party websites. We are not responsible for the privacy
            practices of those websites and encourage you to review their privacy policies independently.
          </p>
        </Section>

        <Section title="12. Changes to This Privacy Policy">
          <p>
            We may update this Privacy Policy from time to time. When we do, we will update the "Last Updated"
            date at the top of this page. If changes are material, we will notify you by email or by posting
            a prominent notice on the platform. Your continued use of the Service after any changes constitutes
            your acceptance of the updated policy.
          </p>
        </Section>

        <Section title="13. Contact Us">
          <p>
            If you have any questions, concerns, or requests regarding this Privacy Policy or our data practices,
            please contact us at:
          </p>
          <p style={{ marginTop: '12px' }}>
            <strong style={{ color: 'var(--text-primary)' }}>Cordia Classroom</strong><br />
            Email: <a href="mailto:support@cordiaai.io" style={{ color: 'var(--accent)' }}>support@cordiaai.io</a><br />
            Website: <a href="https://classroom.cordiaai.io" style={{ color: 'var(--accent)' }}>https://classroom.cordiaai.io</a>
          </p>
        </Section>
      </div>
    </PublicPage>
  );
}

function Section({ id, title, children }) {
  return (
    <div id={id} style={{ marginBottom: '36px', scrollMarginTop: '80px' }}>
      <h2 style={{
        fontSize: '1.15rem',
        fontWeight: '600',
        color: 'var(--accent)',
        marginBottom: '12px',
        paddingBottom: '6px',
        borderBottom: '1px solid var(--border-default)',
      }}>
        {title}
      </h2>
      <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--fs-15)' }}>
        {children}
      </div>
    </div>
  );
}

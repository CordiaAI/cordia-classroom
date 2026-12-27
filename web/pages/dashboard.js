import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { CalendarCheck, ListChecks } from 'lucide-react';
import { apiErrorMessage, apiFetch } from '../lib/api';
import { useRequireAuth } from '../lib/auth';
import { createDashboardOverview } from '../lib/dashboardOrganization';
import { lastGuide, readUserValue, writeUserValue } from '../lib/userStore';
import { markUsed, unmarkUsed, useProgress } from '../lib/progress';
import { dayOneFinished, startWalkthrough, walkthroughEvent } from '../lib/walkthrough';
import { readActivity, dayKey, streakWithFreeze } from '../lib/activity';
import { loadOnboarding, saveOnboardingStep } from '../lib/onboarding';
import { requestTip } from '../lib/tips';
import ClassUpdates from '../components/today/ClassUpdates';
import TodayTasks from '../components/today/TodayTasks';
import WeekGlance from '../components/today/WeekGlance';
import WeekPlan from '../components/today/WeekPlan';
import LearnCordia from '../components/LearnCordia';
import AppSetup from '../components/AppSetup';
import CanvasConnectButton from '../components/CanvasConnectButton';
import DoneCheck from '../components/DoneCheck';
import AssignmentSheet from '../components/AssignmentSheet';
import CourseWork from '../components/CourseWork';
import { canvasStatus } from '../lib/canvas';
import { READY_IN_LIBRARY, acceptChange, buildExamReview, buildReview, dismissAlert, getAlerts, getAnnouncements, getWeek } from '../lib/studyPlans';
import { LoadGate, SectionLoader } from '../components/CordiaLoader';
import { useCachedPage } from '../lib/pageCache';
import { readCalendarCache, rememberCalendar } from '../lib/calendarCache';
import { confirmedTodos, lectureCalendarItems, mergeCalendarItems } from '../lib/lectures';
import { loadBlocks } from '../lib/calendarData';
import { buildBlocks, buildDeadlines, classIndex } from '../lib/calendarViews.mjs';
import { cardsDueTotal } from '../lib/cardCounts.mjs';
import { lastInputWasKey } from '../lib/lastInput';
import { WEEK_HREF } from '../lib/moved.mjs';
import { goTo } from '../lib/navBack.mjs';
import { announcementOf, classUpdates, todayTasks } from '../lib/todayTasks.mjs';
import { deadlineTitle, safeHref } from '../lib/formatters';
import { examReadiness, learnQuestions, nearestExam } from '../lib/examCountdown.mjs';
import FirstGuide from '../components/FirstGuide';
import { WhatsNewCard } from '../components/WhatsNew';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';
import ClassroomsDue from '../components/ClassroomsDue';
import ClassmatesCard from '../components/ClassmatesCard';

const SLOW = Symbol('slow');
// A slow source holds the page (with the loader) this long, then the page shows and it fills in.
const SLOW_MS = 8000;

const FIRST_GUIDE_KEY = 'cordiaFirstGuideDismissed';

const LEGACY_VIEWS = { guides: '/library', classes: '/library', calendar: '/calendar', notes: '/smartnotes' };

function shortDate(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// Today (/dashboard): what to study now, what is due, what changed in your classes and how the week is going. It took in
// the old Your week page: ?plan=week opens its planner in place of the course work.
export default function Today() {
  const router = useRouter();
  const { ready } = useRequireAuth();
  // Deadlines checked off here stay listed, struck through, until the next load.
  const [doneNow, setDoneNow] = useState({});
  const [planning, setPlanning] = useState(null);
  const [reviewing, setReviewing] = useState('');
  const [examReady, setExamReady] = useState(null); // { guideId, percent }
  const [firstGuideHidden, setFirstGuideHidden] = useState(() => Boolean(readUserValue(FIRST_GUIDE_KEY, false)));
  const legacy = LEGACY_VIEWS[router.query.view];
  const progress = useProgress();
  const weekOpen = router.query.plan === 'week';
  const planSlides = useRef(false); // a click slides the planner in; the keyboard and a link show it at once

  useEffect(() => {
    if (ready && legacy) router.replace(legacy);
  }, [ready, legacy, router]);

  // Every source loads together and the page appears once, from cache when returning.
  // The calendar feed can be slow: past 8 s the page shows and Due soon fills in on its own.
  const { data, ready: loaded, update, refresh } = useCachedPage('today', async () => {
    const tz = -new Date().getTimezoneOffset();
    const safe = promise => promise.catch(() => null);
    const orSlow = request => Promise.race([request, new Promise(resolve => setTimeout(() => resolve(SLOW), SLOW_MS))]);
    const orNow = request => Promise.race([request, Promise.resolve(SLOW)]);
    const calendarRequest = safe(apiFetch('/calendar/connection'));
    // Course work (upcoming / missing / completed) is part of the first view, not a card that pops in.
    const courseworkRequest = safe(apiFetch('/calendar/coursework'));
    // What Your week showed: the next 7 days with their study time, last week's, and grades. It reads the same feed.
    const weekRequest = safe(getWeek());
    const usableWeek = result => (Array.isArray(result?.due) ? result : null);
    const [foldersData, guidesData, statsData, streakData, onboardingData, insightsData, notesData, checklistData, , lectureTodos, alertsData, studyWeek, , appsData, canvasData, blocksData, newsData] = await Promise.all([
      safe(apiFetch('/folders')),
      safe(apiFetch('/guides?fields=summary&limit=500')),
      safe(apiFetch('/stats/overview')),
      safe(apiFetch('/stats/streak?tz_offset=' + tz)),
      safe(loadOnboarding()),
      safe(apiFetch('/stats/insights')),
      safe(apiFetch('/smart_notes')),
      safe(apiFetch('/onboarding/checklist')),
      orSlow(calendarRequest),
      safe(confirmedTodos()),
      safe(getAlerts()),
      safe(apiFetch('/stats/week?tz_offset=' + tz)),
      orSlow(courseworkRequest),
      safe(apiFetch('/connectors')),
      safe(canvasStatus()),
      safe(loadBlocks()),
      safe(getAnnouncements()),
      orSlow(weekRequest),
    ]);
    // Asked again now: one that passed 8 s may have answered while something else was still loading.
    const [calendarData, courseworkData, weekData] = await Promise.all([calendarRequest, courseworkRequest, weekRequest].map(orNow));
    // Still out: its answer goes in after this load's own data is on the page (the timeout keeps that order).
    const whenLate = (data, request, change) => { if (data === SLOW) request.then(result => setTimeout(() => update(current => ({ ...current, ...change(result, current) })))); };
    const usableCoursework = result => (result && result !== SLOW && !result.detail ? result : null);
    whenLate(courseworkData, courseworkRequest, result => ({ coursework: usableCoursework(result) }));
    whenLate(weekData, weekRequest, result => ({ week: usableWeek(result) }));
    const failure = [foldersData, guidesData, statsData].find(item => !item || item.detail);
    const guideList = Array.isArray(guidesData?.guides) ? guidesData.guides : [];
    // New account, nothing made yet: the day-one walkthrough starts with "About you".
    if (onboardingData && !onboardingData.completed && !guideList.length && !progress.wt && !dayOneFinished()) startWalkthrough('day1');
    else if (onboardingData && !onboardingData.completed && guideList.length) saveOnboardingStep('done');
    if (guideList.length) markUsed('add');
    if (statsData?.cards_studied) markUsed('cards');
    if (insightsData?.answered) markUsed('quiz');
    if (notesData?.notes?.length) markUsed('notes');
    if (checklistData?.practice) markUsed('practice');
    if (checklistData?.learn_your_way) markUsed('explain');
    const applyCalendar = calendar => {
      rememberCalendar(calendar);
      if (calendar?.connected) markUsed('calendar');
      else if (calendar && !calendar.detail && calendar.connected === false) unmarkUsed('calendar');
    };
    if (calendarData !== SLOW) applyCalendar(calendarData);
    // A late failure keeps the deadlines this device last saw.
    whenLate(calendarData, calendarRequest, (calendar, current) => {
      applyCalendar(calendar);
      return { calendar: calendar && !calendar.detail ? calendar : current.calendar, calendarSlow: false };
    });
    return {
      loadError: failure ? apiErrorMessage(failure?.detail, 'Some Classroom data could not be refreshed. Your saved work is unchanged.') : '',
      folders: Array.isArray(foldersData?.folders) ? foldersData.folders : [],
      guides: guideList,
      stats: statsData && !statsData.detail ? statsData : null,
      streak: streakData && !streakData.detail ? streakData : null,
      onboarding: onboardingData,
      insights: insightsData,
      // Slow feed: show the calendar this device last saw; the fresh one replaces it in place.
      calendar: calendarData === SLOW ? readCalendarCache() : calendarData,
      calendarSlow: calendarData === SLOW && !readCalendarCache(),
      lectureItems: lectureCalendarItems(lectureTodos?.todos),
      alerts: Array.isArray(alertsData?.alerts) ? alertsData.alerts : [],
      studyWeek: Number.isFinite(studyWeek?.minutes) ? studyWeek.minutes : null,
      coursework: usableCoursework(courseworkData),
      apps: appsData || null,
      canvas: canvasData || null,
      blocks: Array.isArray(blocksData?.blocks) ? blocksData.blocks : [],
      news: Array.isArray(newsData?.announcements) ? newsData.announcements : [],
      week: weekData === SLOW ? undefined : usableWeek(weekData),
    };
  }, { enabled: ready && !legacy });
  const loadError = data?.loadError || '';
  const folders = data?.folders || [];
  const guides = data?.guides || [];
  const stats = data?.stats || null;
  const streak = data?.streak || null;
  const insights = data?.insights || null;
  const calendar = data?.calendar || null;
  const calendarSlow = Boolean(data?.calendarSlow);
  const streakInfo = streak ? streakWithFreeze(streak.week || [], streak.current_streak || 0) : null;

  useEffect(() => { if (ready && !legacy) walkthroughEvent('today-opened'); }, [ready, legacy]);

  // Course work (upcoming / missing / completed this term); without a Canvas token Due soon shows.
  const coursework = data?.coursework || null;

  // Feature tips, one per session, each at its moment.
  useEffect(() => {
    if (!stats || !progress.first) return;
    const visit = { days: Math.floor((Date.now() - progress.first) / 86400000) + 1 };
    if (visit.days >= 3 && calendar && !calendar.connected) requestTip('calendar');
    else if (visit.days >= 7 && insights?.answered) requestTip('insights');
  }, [stats, calendar, insights, progress.first]);

  // Exam countdown: the nearest exam in two weeks with a Learn guide (its review set, or any
  // guide with a Learn test date). Readiness needs that one guide's questions.
  const exams = [...(coursework?.upcoming || []), ...(calendar?.connected ? calendar.items || [] : [])].filter(item => item.type === 'exam');
  const exam = data ? nearestExam(data.guides || [], exams) : null;
  useEffect(() => {
    if (!exam?.guideId || examReady?.guideId === exam.guideId) return;
    apiFetch('/guides/' + exam.guideId).then(result => {
      if (result?.guide) setExamReady({ guideId: exam.guideId, percent: examReadiness(learnQuestions(result.guide), result.guide.flashcard_progress?.learn) });
    });
  }, [exam?.guideId]);

  if (!ready || legacy) return null;

  const overview = createDashboardOverview(folders, guides);
  const remembered = lastGuide();
  const continueGuide = (remembered && guides.find(guide => guide.id === remembered.id)) || overview.continueGuide;
  // Canvas deadlines plus to-dos confirmed from lectures, soonest first.
  const dueItems = mergeCalendarItems(calendar?.connected ? calendar.items || [] : [], data?.lectureItems || [])
    .filter(item => new Date(item.due_at).getTime() >= Date.now() - 86400000 && !item.done)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at))
    .slice(0, 3);
  // No answer is not "nothing due".
  const deadlinesFailed = !calendarSlow && (!calendar || Boolean(calendar.detail));
  // The study list: study time from the calendar carries the deadline it is for, so its row can open that plan.
  const index = classIndex(folders);
  const deadlines = buildDeadlines(mergeCalendarItems(calendar?.connected ? calendar.items || [] : [], data?.lectureItems || []), index);
  const tasks = todayTasks({
    exam, percent: exam && examReady?.guideId === exam.guideId ? examReady.percent : null, examGuide: exam && guides.find(guide => guide.id === exam.guideId),
    blocks: buildBlocks(data?.blocks || [], deadlines, index), cardsDue: cardsDueTotal(guides), guide: continueGuide,
  });
  // Study time over the last 7 days, counted by the server the same way as Progress (this
  // browser's own log only until the server answers).
  const activity = readActivity();
  const weekMinutes = data?.studyWeek ?? Math.round(Array.from({ length: 7 }, (_, back) => activity[dayKey(Date.now() - back * 86400000)]?.m || 0).reduce((sum, value) => sum + value, 0));
  // Missing work lives in Course work's Missing tab once Canvas is connected, so it isn't repeated here.
  const alerts = (data?.alerts || []).filter(raw => !(coursework?.connected && raw.kind === 'missing'));
  const updates = classUpdates(alerts, data?.news);
  // The planner's list and today's study time again, after a plan or an item's steps changed them. A failed answer keeps
  // what is on the page.
  async function reloadPlan() {
    const [week, blocks] = await Promise.all([getWeek().catch(() => null), loadBlocks().catch(() => null)]);
    update(current => ({ ...current, week: Array.isArray(week?.due) ? week : current.week ?? null, blocks: Array.isArray(blocks?.blocks) ? blocks.blocks : current.blocks }));
  }
  const togglePlan = () => {
    planSlides.current = !lastInputWasKey();
    const go = { shallow: true, scroll: false };
    // Opening it is a step of its own, so Back closes it; closing it here takes that same step back.
    if (weekOpen) goTo(router, '/dashboard', go);
    else router.push(WEEK_HREF, undefined, go);
  };
  // Exam prep: gather the class's material into a review set and open Learn on it, paced to the
  // exam date (Learn makes the questions). A finished module's review set opens as a guide.
  async function review(alert) {
    setReviewing(alert.id);
    const since = crisisMark();
    const data = alert.kind === 'exam_prep'
      ? await buildExamReview(alert.item_key)
      : await buildReview({ folderId: alert.folder_id, prefix: alert.prefix, title: `${alert.module}: review` });
    setReviewing('');
    const stays = Boolean(data?.guide?.id) && !(await mayLeave(since)); // a 988 reply showed while it was building (lib/crisisStay.mjs)
    if (data?.guide?.id && !stays) {
      if (alert.kind === 'module_done') { dismissAlert(alert.id); router.push(`/guide/${data.guide.id}`); }
      else router.push(`/learn/${data.guide.id}?test=${dayKey(data.due_at || alert.at)}`);
    } else update(current => ({ ...current, alerts: (current.alerts || []).map(item => (item.id === alert.id ? { ...item, summary: stays ? READY_IN_LIBRARY : data?.detail || "That didn't work. Try again." } : item)) }));
  }
  // A date change from email or an announcement: one confirm moves the deadline, its steps,
  // study time and Google Task.
  async function accept(alert) {
    setReviewing(alert.id);
    const data = await acceptChange(alert.change_id);
    setReviewing('');
    if (data?.ok) { await readAnnouncement(alert); refresh(); }
    else update(current => ({ ...current, alerts: (current.alerts || []).map(item => (item.id === alert.id ? { ...item, summary: data?.detail || "That didn't work. Try again." } : item)) }));
  }
  async function dismiss(alert) {
    const announcement = announcementOf(alert);
    update(current => ({
      ...current, alerts: (current.alerts || []).filter(item => item.id !== alert.id),
      news: (current.news || []).map(row => (String(row.canvas_announcement_id) === announcement ? { ...row, read_at: new Date().toISOString() } : row)),
    }));
    await Promise.all([dismissAlert(alert.id), readAnnouncement(alert)]);
  }
  // A date change found in an announcement: once it is answered, the announcement behind it is read too. Left unread,
  // the server would list it as an alert of its own on the next load.
  async function readAnnouncement(alert) {
    if (alert.kind === 'date_change' && announcementOf(alert)) await dismissAlert(`announcement:${announcementOf(alert)}`);
  }
  const firstWeek = !progress.first || Date.now() - progress.first < 7 * 86400000;
  // The day-one walkthrough makes a first guide its own way; the first-guide card waits for it.
  const walking = progress.wt?.status === 'active';

  return (
    <LoadGate ready={loaded} label="Loading Today">
    <div className="c-page today">
      <header className="c-page-head">
        <div>
          <h1 className="c-title">Today</h1>
          <p className="c-meta today-line today-date">{new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        </div>
        <button type="button" className="c-btn c-btn--secondary" onClick={togglePlan} data-agent-target="today.plan"><CalendarCheck size={18} strokeWidth={1.75} aria-hidden="true" />{weekOpen ? 'Close planner' : 'Plan my week'}</button>
      </header>

      {!walking && <WhatsNewCard />}

      {loadError && (
        <div className="today-error" role="alert">
          <span>{loadError}</span>
          <button type="button" className="c-btn c-btn--secondary" onClick={refresh}>Retry</button>
        </div>
      )}

      {!guides.length && !loadError && !firstGuideHidden && !walking && (
        <FirstGuide canvas={data?.canvas} coursework={coursework} onDismiss={() => { setFirstGuideHidden(true); writeUserValue(FIRST_GUIDE_KEY, true); }} />
      )}

      <TodayTasks tasks={tasks} onPlan={setPlanning} quiet={weekOpen} />

      {/* The planner lists the same work, so it takes the list's place while it is open. */}
      {weekOpen && <WeekPlan slides={planSlides.current} week={data?.week} onReload={reloadPlan} onSteps={setPlanning} />}
      {weekOpen && (coursework?.connected || calendar?.connected) ? null : coursework?.connected ? (
        <CourseWork data={coursework} onPlan={setPlanning}
          extraUpcoming={(data?.lectureItems || []).filter(item => !item.done && new Date(item.due_at).getTime() >= Date.now() - 86400000)}
          actions={<Link href="/calendar" className="c-btn c-btn--quiet today-see-calendar">See calendar</Link>} />
      ) : (
      <section className="c-section" aria-labelledby="due-title">
        <div className="c-row">
          <h2 id="due-title" className="c-section-title">Due soon</h2>
          <span className="c-spacer" />
          <Link href="/calendar" className="c-btn c-btn--quiet today-see-calendar">See calendar</Link>
        </div>
        {deadlinesFailed && (
          <div className="today-failed" role="alert">
            <span className="today-line">Your deadlines didn’t load.</span>
            <button type="button" className="c-btn c-btn--secondary" onClick={refresh}>Retry</button>
          </div>
        )}
        {(dueItems.length > 0 || calendarSlow) ? (
          <div className="c-card c-list">
            {calendarSlow && <SectionLoader height={3 * 61} label="Loading deadlines" />}
            {dueItems.map(item => (
              <div key={item.id} className={'c-list-row today-due' + (doneNow[item.id] ? ' is-done' : '')}>
                <DoneCheck id={item.id} title={item.title} done={Boolean(doneNow[item.id])} onChange={done => setDoneNow(current => ({ ...current, [item.id]: done }))} />
                <a className="c-grow c-truncate today-due-link" href={safeHref(item.url, '/calendar')} target={item.url && !item.internal ? '_blank' : undefined} rel={item.url && !item.internal ? 'noreferrer' : undefined}>{deadlineTitle(item)}</a>
                <span className="c-meta">{shortDate(item.due_at)}</span>
                {!item.internal && (
                  <button type="button" className="c-icon-btn" aria-label={`Plan ${item.title}`} title="Steps and study time" onClick={() => setPlanning(item)}>
                    <ListChecks size={18} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : deadlinesFailed ? null : calendar?.connected || data?.canvas?.connected ? (
          <p className="c-meta today-line today-none">Nothing due in the next few days.</p>
        ) : (
          <CanvasConnectButton card className="c-btn c-btn--secondary" spot="canvas-connect" />
        )}
      </section>
      )}

      <ClassroomsDue />

      <ClassmatesCard />

      <ClassUpdates updates={updates} busy={reviewing} onAccept={accept} onReview={review} onDismiss={dismiss} />

      <WeekGlance streak={streakInfo} minutes={weekMinutes} week={data?.week} onOpen={() => walkthroughEvent('insights-opened')} />

      {planning && <AssignmentSheet item={planning} onClose={() => { setPlanning(null); reloadPlan(); }} />}

      <AppSetup canvasConnected={Boolean(calendar?.connected)} apps={data?.apps} canvas={data?.canvas} />

      {firstWeek && (dayOneFinished(progress) || !progress.wt) ? <LearnCordia hideWhenComplete compact /> : null}

      <style jsx>{`
        .today-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 12px 12px 18px; border-radius:var(--r-card); background: var(--error-bg); color: var(--error); font-weight:600; }
        .today-none, .today-date { margin: 0; }
        :global([data-bg='own']) .today-date { margin-top: 4px; } /* the title and the date each have a pane there */
        /* Words that sit straight on the page (styles/glass.css gives them a pane over an own photo). */
        :global([data-bg='own'] .today-line) { --olive-ink: var(--card-olive-ink); --error: var(--card-error); }
        .today-failed { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
        .today-due { gap: 14px; }
        .today-due .c-meta { flex: none; white-space: nowrap; }
        .today-due-link { color: var(--ink); text-decoration: none; }
        .today-due.is-done .today-due-link { color: var(--muted); text-decoration: line-through; }
        @media (max-width: 767px) {
          /* The Canvas tab has the calendar; on a phone the heading keeps its one line. */
          :global(.today-see-calendar) { display: none !important; }
        }
      `}</style>
    </div>
    </LoadGate>
  );
}

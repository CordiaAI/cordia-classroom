// examGuard.js: Cordia does not read quiz or exam pages. One small module, loaded by background.js and the
// side panel before anything is captured. The same rules live in backend/services/exam_guard.py; both are tested
// against tests/fixtures/exam_urls.json so they cannot drift apart. When a page cannot be told apart from an
// active attempt, it is refused. Review and results pages count as quiz pages on purpose: the address does not say
// whether the quiz is still open for classmates.
(function (root) {
  const MESSAGE = "Cordia doesn't work on quizzes or exams, including their review pages.";
  const POLICY_URL = 'https://classroom.cordiaai.io/honor-code#quizzes-and-exams';

  // Tested against the lower-cased path + query of the address (schools host these on their own domains).
  const PATH_RULES = [
    // Canvas classic quizzes: taking, results of an attempt, attempt history.
    /\/courses\/\d+\/quizzes\/\d+\/(?:take|submissions|history)(?:[/?#]|$)/,
    // Canvas New Quizzes and other quiz tools launched through LTI.
    /quiz[-_]lti/,
    // Blackboard Original: taking and reviewing an assessment.
    /\/webapps\/assessment\/(?:take|review)\//,
    /launchassessment\.jsp/,
    // Blackboard Ultra: an attempt at an assessment.
    /\/ultra\/.*\/assessment\/[^/?#]+(?:\/overview)?\/attempt(?:[/?#]|$)/,
    // Moodle: attempting, the summary before submitting, and the review page.
    /\/mod\/quiz\/(?:attempt|review|summary|processattempt|startattempt)\.php/,
    // Brightspace: an attempt at a quiz.
    /\/d2l\/lms\/quizzing\/user\/(?:attempt\/|quiz_attempt_page\.d2l|quiz_submissions_attempt\.d2l)/,
  ];

  // Exam and proctoring services. A page on, or embedding, one of these is not read.
  const PROCTOR_HOSTS = /(?:^|\.)(?:respondus\.com|proctorio\.com|getproctorio\.com|honorlock\.com|examity\.com|proctoru\.com|examsoft\.com|lockdownbrowser\.com)$/;
  const QUIZ_LTI_HOST = /(?:^|\.)quiz-lti-[a-z0-9-]+\.instructure\.com$/;

  function parse(value) {
    try { return new URL(String(value || '')); } catch (_) { return null; }
  }

  function blockedByUrl(value) {
    const url = parse(value);
    if (!url || !/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    if (PROCTOR_HOSTS.test(host) || QUIZ_LTI_HOST.test(host)) return true;
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch (_) { /* keep the raw path */ }
    const target = (path + url.search).toLowerCase();
    return PATH_RULES.some(rule => rule.test(target));
  }

  // The page's own markers: frame and script addresses the page embeds, as read by probeScript() below.
  function blockedByMarkers(markers) {
    const sources = [...(markers?.frames || []), ...(markers?.scripts || [])];
    return sources.some(source => {
      const url = parse(source);
      if (!url) return false;
      const host = url.hostname.toLowerCase();
      return PROCTOR_HOSTS.test(host) || QUIZ_LTI_HOST.test(host) || /quiz[-_]lti/i.test(source);
    }) || Boolean(markers?.proctorElement);
  }

  // Runs inside the page (chrome.scripting.executeScript func). Self-contained: no outer variables.
  function probeScript() {
    const sources = selector => [...document.querySelectorAll(selector)]
      .map(node => node.src || node.getAttribute('data-src') || '').filter(Boolean);
    return {
      frames: sources('iframe, frame'),
      scripts: sources('script[src]'),
      proctorElement: Boolean(document.querySelector('[id^="proctorio" i], [class*="proctorio" i], [id*="respondus" i], [id*="honorlock" i]')),
    };
  }

  const api = { MESSAGE, POLICY_URL, blockedByUrl, blockedByMarkers, probeScript };
  root.CordiaExamGuard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);

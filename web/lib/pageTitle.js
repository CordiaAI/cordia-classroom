// Every page has its own tab title ("Library — Cordia Classroom"), so tabs, history, bookmarks and
// screen readers can tell pages apart. Pages about one thing (a guide, a lecture, a class) set
// their own title with pageTitle(name).
export const BRAND = 'Cordia Classroom';

export const pageTitle = name => (name ? `${name} — ${BRAND}` : BRAND);

const TITLES = {
  '/': 'Study smarter', '/login': 'Sign in', '/signup': 'Sign up', '/dashboard': 'Dashboard', '/home': 'New chat', '/chat/[id]': 'Chat', '/library': 'Library',
  '/canvas': 'Canvas', '/calendar': 'Calendar', '/week': 'Your week', '/progress': 'Progress', '/assistant': 'Assistant',
  '/tutor': 'Tutor', '/settings': 'Settings', '/billing': 'Billing', '/pricing': 'Pricing', '/create': 'Write cards',
  '/flashcards/study': 'Flashcards', '/practice': 'Practice', '/session': 'Study session',
  '/smartnotes': 'Notes', '/instructors': 'Instructors', '/install-extension': 'Get the extension', '/mission': 'Features',
  '/privacy': 'Privacy Policy', '/connect/claude': 'Use with Claude', '/terms': 'Terms of Service', '/honor-code': 'Honor Code', '/copyright': 'Copyright',
  '/feedback-review': 'Feedback', '/admin': 'Admin', '/auth/callback': 'Signing in', '/oauth/consent': 'Connect an app', '/reset-password': 'Reset password',
  '/guide/[id]': 'Study guide', '/lecture/[id]': 'Lecture', '/folder/[id]': 'Class', '/class/[id]': 'Class',
  '/quiz/[guideId]': 'Quiz', '/learn/[guideId]': 'Learn', '/explore': 'Discover', '/practice/[guideId]': 'Practice', '/nclex/[guideId]': 'NCLEX practice',
  '/play/[guideId]': 'Blocks', '/404': 'Page not found', '/u/[username]': 'Profile', '/settings/privacy': 'Profile and privacy', '/friends': 'Friends', '/sets/[id]': 'Study guide',
};

export const routeTitle = pathname => pageTitle(TITLES[pathname]);

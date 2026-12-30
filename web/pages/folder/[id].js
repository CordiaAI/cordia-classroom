import { useShellSwitch } from '../../lib/useNewShell';
import { LoadingArea } from '../../components/CordiaLoader';
import ClassPageLegacy from '../../components/ClassPageLegacy';
import ClassProject from '../../components/ClassProject';

// A class page. With the new shell's switch on (lib/useNewShell.js) the class works like a project
// (components/ClassProject.js, docs/redesign/PLAN.md T7) at every width: its header, a composer scoped
// to the class, the tabs, the exam card and Due soon; a phone's layout is in styles/phone.css. With it
// off it is the older page (components/ClassPageLegacy.js), unchanged. While the page hydrates neither
// shows yet, so one never flashes before the other; both load their data behind the same breathing mark.
export default function ClassPage() {
  const shell = useShellSwitch();
  if (shell === null) return <LoadingArea phase="waiting" label="Loading class" />;
  return shell ? <ClassProject /> : <ClassPageLegacy />;
}

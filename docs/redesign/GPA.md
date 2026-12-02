# GPA calculator (GP1)

From Jude, 2026-12-02, as sent to the director. This is the "GPA task" RV1 is queued behind.

Sonnet builder, its own draft pull request with review, director-review, then ready to merge. It touches Settings, the rail and the backend, so it is queued after the sidebar classes task (the glass task touches the same Settings sheet) and before RV1. It needs a fly deploy after merge, and its migration is written NOT APPLIED with the SQL sent to Jude.

## What it does

Students enter credit hours for each class and see their GPA, worked out from their Canvas grade estimates or grades they type in.

## Credits

Stored per student, on their own class row in `folders`, never on the shared classes table.

- Settings gets a new "Classes" tab (key "classes", with `?section=classes`). One row per active class: name, credit hours (0 to 12, steps of 0.5), grade source ("From Canvas" when the class is linked, otherwise a letter or percent the student enters, and a Canvas class can switch to "Use my own grade"), and a "Doesn't count toward GPA" switch for pass/fail, audit or withdrawn. Saves on change with the usual saved state; no Save button.
- The Add class flow gets an optional "Credits" field.
- The first time the Grades tool opens with any counting class missing credits, a sheet asks for all of them at once ("How many credits is each class?"), with Skip. A class without credits is left out and listed as "Add credits to include this class", never counted as 0.

## The Grades tool

A new rail tool "Grades", key "grades", after Progress; its own page `/grades` and a T6 pane on wide screens.

- At the top: "Estimated GPA" with two decimals, the term's total credits, and one line on how many classes count. It says "Estimated" while any grade comes from an in-progress Canvas estimate or a typed percent.
- Below that, one row per class: name, letter and percent, credits, grade points, and its share of the GPA. Tapping a row opens that class's Grades tab.
- What-if: each row has a letter picker that changes the projected GPA live, marked "What if", with Reset. Nothing is saved from a what-if.
- Overall GPA (optional): "Add your GPA before this term" takes a previous cumulative GPA and credits, and shows a combined overall GPA beside the term GPA.
- Empty state: with no classes, one line and an Add a class button. With classes but no grades yet, it shows credits and says grades appear once Canvas posts them or you add them.

## The math

A pure, fully tested module, `backend/services/gpa.py`, with a matching web copy only if needed for the live what-if.

- GPA = sum(grade points × credits) / sum(credits) over counting classes with credits and a letter.
- Default plus/minus 4.0 scale: A+ and A 4.0, A- 3.7, B+ 3.3, B 3.0, B- 2.7, C+ 2.3, C 2.0, C- 1.7, D+ 1.3, D 1.0, D- 0.7, F 0.
- A "Grade scale" setting on the Classes tab: Plus/minus (the default), Whole letters only, or A+ counts as 4.33.
- A percent becomes a letter with the class's own Canvas grading scale when Canvas shares one (`grades.canvas_scale`), otherwise the common scale in `grades.py`. Round only for display, never mid-calculation.
- Tests: every letter, every scale setting, excluded classes, a missing-credits class, half credits, the combined overall GPA, and no classes.

## Data and speed

- One endpoint, `GET /grades/summary`, returns every class's letter, percent, source, credits and the GPA in one call. It uses the grade data the Canvas sync already stores, with no live Canvas call per class on page load. If a class's stored grade is older than the last sync, say so with "as of <time>" instead of fetching.
- Migration (NOT APPLIED): `folders` gets `credits numeric(4,1) null`, `counts_toward_gpa boolean default true`, `own_grade text null` (a letter or a percent); `user_profiles` gets `gpa_scale text default 'plus_minus'`, `prior_gpa numeric(3,2) null`, `prior_credits numeric(5,1) null`. Check constraints on the ranges. Until Jude applies it, the Classes tab and Grades tool show "Not set up yet" and nothing errors.

## Other places

- Progress gets an "Estimated GPA" tile next to the stat tiles; tapping it opens Grades.
- Each class page's Grades tab gets one line: "<credits> credits · <share>% of your GPA", or "Add credits" linking to Settings › Classes.
- The Tutor gets one read-only tool, `get_gpa`, returning the summary, plus an open-Grades action, so "what's my GPA?" and "what do I need in Bio to keep a 3.5?" work. It's worded as an estimate and changes nothing. Put the tool in TU2's tool list if #301 is still open, otherwise TU1's first item.
- Ask Cordia (ASK-CORDIA.md) can explain the Grades page by pointing once AC1 lands; no extra work now beyond agent targets.

## Privacy

GPA, grades and credits are the student's own. They never appear on public profiles, in class sets, in Discover, in sharing or in anything a classmate can see, and they never go into memory. Include them in account export and deletion.

## Everywhere

Every new control gets its `data-agent-target` id; the "Doesn't count toward GPA" switch and grade fields are ordinary clickable targets. Works at 390px, from the keyboard, in dark mode and with reduced motion. Website-finish runs on Settings › Classes, the Grades page and the Progress tile.

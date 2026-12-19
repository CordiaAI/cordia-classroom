"""Cordia does not read quiz or exam pages. The same rules as extension/examGuard.js (both are tested against
tests/fixtures/exam_urls.json). The extension stops itself on these pages; this is the second check, so a
capture that gets past it (an old extension, a direct call) is refused too. A page that cannot be told apart from
an active attempt is refused, and review pages count as quiz pages."""

import re
from typing import Optional
from urllib.parse import unquote, urlparse

from fastapi import HTTPException

MESSAGE = "Cordia doesn't work on quizzes or exams, including their review pages."

# Tested against the lower-cased path + query of the address (schools host these on their own domains).
PATH_RULES = [re.compile(rule) for rule in (
    r"/courses/\d+/quizzes/\d+/(?:take|submissions|history)(?:[/?#]|$)",
    r"quiz[-_]lti",
    r"/webapps/assessment/(?:take|review)/",
    r"launchassessment\.jsp",
    r"/ultra/.*/assessment/[^/?#]+(?:/overview)?/attempt(?:[/?#]|$)",
    r"/mod/quiz/(?:attempt|review|summary|processattempt|startattempt)\.php",
    r"/d2l/lms/quizzing/user/(?:attempt/|quiz_attempt_page\.d2l|quiz_submissions_attempt\.d2l)",
)]
PROCTOR_HOSTS = re.compile(
    r"(?:^|\.)(?:respondus\.com|proctorio\.com|getproctorio\.com|honorlock\.com|examity\.com|proctoru\.com|examsoft\.com|lockdownbrowser\.com)$")
QUIZ_LTI_HOST = re.compile(r"(?:^|\.)quiz-lti-[a-z0-9-]+\.instructure\.com$")


def is_exam_url(value: Optional[str]) -> bool:
    """True when the address is a quiz or exam page (taking it, reviewing it, or a proctoring service)."""
    try:
        url = urlparse(str(value or "").strip())
        host = (url.hostname or "").lower()
    except ValueError:
        return False
    if url.scheme not in ("http", "https") or not host:
        return False
    if PROCTOR_HOSTS.search(host) or QUIZ_LTI_HOST.search(host):
        return True
    target = (unquote(url.path) + ("?" + url.query if url.query else "")).lower()
    return any(rule.search(target) for rule in PATH_RULES)


def refuse_exam_url(value: Optional[str]) -> None:
    """Raises 422 (code "exam_page") when a capture's source address is a quiz or exam page."""
    if is_exam_url(value):
        raise HTTPException(status_code=422, detail={"code": "exam_page", "message": MESSAGE})

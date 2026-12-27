"""Earlier chat messages as a model reads them again: whole when they fit, otherwise shortened with a note that says so.

A message cut with no note reads as a reply that stopped halfway, and the Tutor then told students its last message had
been cut off when it had not. Used by the Tutor agent (services/tutor_agent.history_messages) and by the side panel's
answer (services/llm.answer_question).
"""
HISTORY_CHARS = 2_000  # an older message
RECENT_CHARS = 12_000  # the newest messages: "the second one" or "explain that again" is about these, so they stay whole
RECENT_MESSAGES = 2
TAIL_CHARS = 500  # the end of a shortened message is kept too: it is where a question or an offer sits
SHORTENED = "\n[The middle of this message is left out of your copy to save space. The student saw all of it; it was not cut off.]\n"


def shorten(text: str, limit: int) -> str:
    text = str(text or "").strip()
    if len(text) <= limit:
        return text
    return text[:limit - TAIL_CHARS - len(SHORTENED)].rstrip() + SHORTENED + text[-TAIL_CHARS:].lstrip()


def shortened_all(texts: list) -> list:
    """The texts in order, the newest RECENT_MESSAGES of them up to RECENT_CHARS and the older ones up to HISTORY_CHARS."""
    newest = len(texts) - RECENT_MESSAGES
    return [shorten(text, RECENT_CHARS if index >= newest else HISTORY_CHARS) for index, text in enumerate(texts)]

"""How a Tutor reply reads, checked after the model writes it (the prompt asks for the same; this is the guard).

- plain_opening: drops a slang or filler opener ("Yo,", "Hey there!", "Great question!").

A reply written without the student's material is checked for unsupported specifics by a light model call after
it lands (services/llm.check_unsupported_claims, POST /tutor/check-claims), not by word patterns here.
"""
import re

# A slang or filler opener counts only when punctuation follows it ("Yo, here's…", "Hey there! …",
# "Great question! …"), so real words that start the same way stay ("Yo-yo dieting", "Hey Jude is…",
# "Dude ranches", "What's up with…", "Good question to ask: …", "Okay so-called experts").
# Linear time (security review): runs of one kind of character (spaces, repeated letters, digits) are taken
# whole (++, *+) wherever what follows can't start with that same character, so nothing is tried twice.
SLANG = (r"yo++|ay++o*+|sup|wa++s++up|what'?s\s++up|hey++(?:\s++there)?|heya|hiya|dude|bro|fam|lol|ok(?:ay)?\s++so|"
         r"alright\s++so|so\s++basically")
# A period after a slang word ends a sentence the word belongs to ("Fam. Medicine is…"), so slang takes a comma,
# "!" or a dash; only "great/good question" may end with a period.
SLANG_OPENER = re.compile(rf"^\s*+(?:(?:{SLANG})(?:[,!]++|\s*+[—–])|(?:great|good)\s++question[!.,]++)\s++", re.IGNORECASE)


def plain_opening(answer: str) -> str:
    """The reply without a slang or filler opener; unchanged when that opener is all there is."""
    text = answer or ""
    match = SLANG_OPENER.match(text)
    rest = text[match.end():] if match else ""
    if not match or not rest.strip():
        return text
    return rest[:1].upper() + rest[1:]

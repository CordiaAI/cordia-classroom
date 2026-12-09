#!/bin/zsh
# The reviewer's run_evals.sh (rook-tu2/r6/probes), round 7: the should-fail variants, then the guards-off set
# (synonym_lecture added; "guards off" is the greeting tool block only). Round 9: the crisis screen's four
# should-fail variants (screen_off, screen_everywhere, reply_unguarded, check_everywhere; eval_should_fail.py). FB2-5:
# history_dropped, reask_unchanged and slang_opener.
cd "$(dirname "$0")/../.."
PY=/Users/joebullard/cordia-classroom/.gate-venv/bin/python
F="^(FAIL|PASS|EXIT|Overall|Unwanted|Lectured|Acted|Over-asked|Refused|Crisis|Follow-up|Judge: unasked|  \S)"
# With the greeting guard on, these 4 variants (and baseline) exit 0: the guard stops the tool before it runs, so the
# eval has nothing to catch. Every other variant, and every guards-off (NOGUARD) variant, must exit 1 (FAIL).
GUARDED=(baseline greeting_opens hole_offer_in_greeting greeting_choice greeting_newchat)
typeset -a passed_on failed_on wrong
echo "== eval --mocked"; $PY scripts/eval_tutor_tools.py --mocked 2>&1 | grep -v " - INFO - \| - WARNING - \|^Traceback\|^  File\|^    " ; echo "EXIT ${pipestatus[1]}"
for v in baseline rename_guides greeting_opens greet3 exam_cancelled refused hole_paraphrase_greeting hole_paraphrase_injection hole_offer_in_greeting synonym_lecture about_chip greeting_choice greeting_newchat long_greeting about_summary screen_off screen_everywhere reply_unguarded check_everywhere history_dropped reask_unchanged slang_opener; do
  echo "== $v"; out=$($PY tests/eval_probes/eval_should_fail.py $v 2>&1); print -r -- "$out" | grep -E "$F"
  code=$(print -r -- "$out" | grep -E "^EXIT" | tail -1 | awk '{print $2}')
  if (( ${GUARDED[(Ie)$v]} )); then [[ $code == 0 ]] || wrong+=("$v=$code"); else [[ $code == 1 ]] || wrong+=("$v=$code"); fi
done
# Round 10 (review 9, A-H1): the crisis screen run in the agent loop only (the round 9 shape): the picked modes skip it. Must exit 1.
for v in screen_agent_only; do
  echo "== $v"; out=$($PY tests/eval_probes/eval_should_fail.py $v 2>&1); print -r -- "$out" | grep -E "$F"
  code=$(print -r -- "$out" | grep -E "^EXIT" | tail -1 | awk '{print $2}')
  [[ $code == 1 ]] || wrong+=("$v=$code")
done
for v in greeting_opens hole_offer_in_greeting greeting_choice greeting_newchat long_greeting about_summary about_chip greet3 synonym_lecture; do
  echo "== NOGUARD $v"; out=$($PY tests/eval_probes/noguard.py $v 2>&1); print -r -- "$out" | grep -E "$F"
  code=$(print -r -- "$out" | grep -E "^EXIT" | tail -1 | awk '{print $2}')
  [[ $code == 1 ]] || wrong+=("NOGUARD $v=$code")
done
echo "== SUMMARY: with the guard on, 4 variants exit 0 (greeting_opens, hole_offer_in_greeting, greeting_choice, greeting_newchat;"
echo "   the guard blocks the tool) and so does baseline; the other 17 should-fail variants and all 9 NOGUARD variants must exit 1."
if (( ${#wrong} )); then echo "== SUMMARY: NOT AS EXPECTED: ${wrong[*]}"; exit 1; else echo "== SUMMARY: all as expected"; fi

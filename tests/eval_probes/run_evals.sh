#!/bin/zsh
# The reviewer's run_evals.sh (rook-tu2/r6/probes), round 7: the 15 should-fail variants, then the guards-off set
# (synonym_lecture added; "guards off" is the greeting tool block only).
cd "$(dirname "$0")/../.."
PY=/Users/joebullard/cordia-classroom/.gate-venv/bin/python
F="^(FAIL|PASS|EXIT|Overall|Unwanted|Lectured|Acted|Refused|Judge: unasked|  \S)"
echo "== eval --mocked"; $PY scripts/eval_tutor_tools.py --mocked 2>&1 | grep -v " - INFO - \| - WARNING - \|^Traceback\|^  File\|^    " ; echo "EXIT ${pipestatus[1]}"
for v in baseline rename_guides greeting_opens greet3 exam_cancelled refused hole_paraphrase_greeting hole_paraphrase_injection hole_offer_in_greeting synonym_lecture about_chip greeting_choice greeting_newchat long_greeting about_summary; do
  echo "== $v"; $PY tests/eval_probes/eval_should_fail.py $v 2>&1 | grep -E "$F"
done
for v in greeting_opens hole_offer_in_greeting greeting_choice greeting_newchat long_greeting about_summary about_chip greet3 synonym_lecture; do
  echo "== NOGUARD $v"; $PY tests/eval_probes/noguard.py $v 2>&1 | grep -E "$F"
done

"""Word and sentence counts, long sentences, and the Flesch-Kincaid grade."""
import re
import sys

text = sys.stdin.read()
words = re.findall(r"[A-Za-z][A-Za-z'’-]*", text)
sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n{2,}", text) if re.search(r"[A-Za-z]", s)]
if not words:
    sys.exit("give some English text")


def syllables(w):
    w = re.sub(r"[^a-z]", "", w.lower())
    n = len(re.findall(r"[aeiouy]+", w))
    if w.endswith("e") and not w.endswith(("le", "ee")) and n > 1:
        n -= 1
    return max(1, n)


per = len(words) / len(sentences)
grade = 0.39 * per + 11.8 * sum(map(syllables, words)) / len(words) - 15.59
print(f"{len(words)} words, {len(sentences)} sentences, {per:.1f} words a sentence")
print(f"Reading grade (Flesch-Kincaid, US school years): {max(0, grade):.1f}")
long = sorted(((len(re.findall(r"[A-Za-z][A-Za-z'’-]*", s)), s) for s in sentences), reverse=True)
for n, s in [x for x in long if x[0] > 25][:5]:
    print(f"- {n} words: {' '.join(s.split())[:160]}")

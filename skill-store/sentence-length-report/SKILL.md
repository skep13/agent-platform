---
name: sentence-length-report
description: Report the longest and average sentence length in a text file.
category: writing
---
Use when you want to check that sentences are not too long.

1. Split into sentences and measure. Write sent.py:
   `import re,sys
text=open(sys.argv[1]).read()
sentences=[s.strip() for s in re.split(r'[.!?]+',text) if s.strip()]
lens=[len(s.split()) for s in sentences]
if lens:
    print('sentences',len(lens))
    print('avg',round(sum(lens)/len(lens),1))
    print('longest',max(lens))
    longest=max(sentences,key=lambda s:len(s.split()))
    print('longest text:',longest[:80])`
2. Run: `python3 sent.py doc.txt`.
3. Sentences over ~25 words are usually worth splitting.
4. Abbreviations ("Dr.", "e.g.") can fool the splitter; accept some noise.
5. Average under 20 is comfortable for most prose.
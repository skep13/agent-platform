# Brand

The three chosen marks, as SVG. Choices and their history are in [docs/DECISIONS.md](../docs/DECISIONS.md);
the design lab (`apps/chat-design`, Brand → Logos) shows them at real sizes beside the options
that were not picked.

| File | Mark | Used by |
| --- | --- | --- |
| `room-of-ais.svg` | **Lit windows**: four rounded rooms, the top-right one lit in teal | The company and its site |
| `oriel.svg` | **The Oriole**: a pixel songbird with a teal breast | Oriel, the personal agent: the app in this repo |
| `annex.svg` | **The Extension**: a teal square with a light corner square | Annex, the global app (planned) and its site |

Colours: teal `#14a39a`, text `#e4e4e4`, background `#09090a`; on light backgrounds the text
colour is `#17181b`. Red is kept for real problems only.

Oriel's app icons (web, phone, desktop) are made from the Oriole's bitmap in
`apps/chat-design/src/pixel.tsx` by `python3 scripts/oriel-icons.py`.

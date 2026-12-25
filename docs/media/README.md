# Product media

Every screenshot, video and GIF here comes from the real Publik Code app. Nothing uses a mock model.

| File | What it shows |
|:---|:---|
| `cover.png` | Listing cover (1200×630), rendered from `src/cover.html` around a real app screenshot by `scripts/render-cover.ts` (re-render with `03-agent-editing.png` once captured). |
| `01-first-run.png` | First launch: connect Publik after reading the disclosure, or use your own key. |
| `02-publik-linking.png` | Publik connected: balance and the open-a-project step. |
| `05-settings-own-key.png` | Bring-your-own-key form. |
| `03-agent-editing.png`, `04-diff-approval.png` | A task on a small **sample** project: a finished transcript, and an edit waiting for approval with line numbers. |
| `06-bash-approval-dark.png`, `07-chats-dark.png`, `08-out-of-credit.png` | Dark mode: a risky command's approval card; the chats sidebar. Light: the out-of-credit message. |

0.3.0 screenshots come from `scripts/capture-design.ts`, which uses scripted local servers (a sample project, no live model calls). `cover.png` is unchanged from 0.2.0. `demo.mp4` and `demo.gif` (older, live captures) are not in this folder.

## Re-capture

```sh
npm run build
npx tsx scripts/capture-media.ts                 # no model calls
MEDIA_LIVE=1 npx tsx scripts/capture-media.ts    # live Publik call; needs a linked computer with balance
npx tsx scripts/render-cover.ts
# video → mp4 + gif
ffmpeg -y -i artifacts/demo-video/*.webm -vf "fps=30,scale=1280:-2" -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart docs/media/demo.mp4
ffmpeg -y -ss 3 -t 7 -i docs/media/demo.mp4 -vf "fps=12,scale=960:-1" artifacts/gif/%04d.png && gifski -o docs/media/demo.gif --fps 12 artifacts/gif/*.png
```

The capture script isolates its profile and temp project and removes them afterwards.

# ControlTower — HackerEarth Submission Checklist (Microsoft Build AI Hackathon)

**Hard deadline: Jun 14, 2026, 11:59 PM IST. Our target: submitted by 9:00 PM IST (3-hour buffer).**
**Rule reminder: ALL four deliverables are mandatory — missing any one = elimination.**

---

## The 4 deliverables (gather BEFORE opening the form)

| # | Deliverable | Spec | Source | Status |
|---|---|---|---|---|
| 1 | Project deck | PDF, **≤10 slides**, **≤20 MB**, named **`ControlTower_Deck.pdf`** (TeamName_Deck.pdf convention) | Export from `deck/ControlTower_Deck.html` (steps below) | ☐ |
| 2 | Demo video | **≤3 min**, MP4, **720p+**, YouTube **unlisted** link, live walkthrough w/ voiceover (not slides) | Record per `deck/VIDEO_SCRIPT.md` | ☐ |
| 3 | GitHub repo | **PUBLIC**, README ≤3 pages incl. **AI tools disclosure** | `09-ms-build-ai/` pushed to a public repo | ☐ |
| 4 | Live link | Interactive URL, up **≥30 days**, no login (or test creds provided) | Vercel dashboard URL (tower on Render behind it) | ☐ |

### 1 · Deck: HTML → PDF export
1. Open `deck/ControlTower_Deck.html` in Chrome or Edge.
2. **Before printing:** paste real screenshots over every `[SCREENSHOT: …]` placeholder (edit the HTML: replace each `<div class="shot">…</div>` with `<img src="…" style="width:100%;border-radius:10px;">` or paste data-URI images). Also fill the repo URL + live URL on slide 10.
3. Ctrl+P → Destination: **Save as PDF** → More settings:
   - Margins: **None**
   - Scale: **Default (100)**
   - **Background graphics: ON** (critical — dark theme disappears without it)
   - Paper size: leave default; the file's `@page` rule forces 16:9 landscape.
4. Verify the PDF: exactly **10 pages**, dark background on every page, file size <20 MB.
5. Rename to **`ControlTower_Deck.pdf`**.

### 2 · Video: YouTube unlisted upload
1. Record per `deck/VIDEO_SCRIPT.md` (file: `ControlTower_Demo.mp4`, 1080p, ≤3:00).
2. youtube.com → Create (top-right camera icon) → **Upload videos** → select the MP4.
3. Details:
   - Title: `ControlTower — Govern Your AI Agent Fleet (Microsoft Build AI Hackathon Demo)`
   - Description: 2 lines + repo link + live link.
   - Audience: **Not made for kids**.
4. Visibility: **Unlisted** (NOT Private — judges can't open Private; NOT Public unless you want it indexed).
5. Wait for processing to reach **HD (720p/1080p)** before submitting the link — a freshly uploaded video shows only 360p for several minutes and judges may watch immediately.
6. Test the link in an incognito window (proves no login needed). Copy the `https://youtu.be/…` short link.

### 3 · Repo: final checks
- [ ] Repo visibility **Public** (Settings → General → Danger Zone if currently private).
- [ ] README contains, in ≤3 pages: description, setup steps, dependencies, architecture overview, team details, AND an explicit **"AI tools disclosure"** section: *"Built with GitHub Copilot and Claude Code. LLM inference via GitHub Models (gpt-4o-mini). Multi-agent workload built on Microsoft AutoGen."* — **this disclosure is required by the rules.**
- [ ] **No secrets anywhere**: `git grep -i "github_pat\|ghp_\|GITHUB_TOKEN="` returns nothing committed; `.env` is git-ignored. (Rotate the PAT after judging regardless.)
- [ ] Tests green in CI or at least documented as passing locally (`CT_MOCK=1 pytest`).
- [ ] Clone-from-scratch sanity: a judge following the README can run mock mode without any token.

### 4 · Live link: final checks
- [ ] Vercel dashboard URL loads in incognito; "▶ Run demo" works with **tower alone** (no workload running).
- [ ] WS works over `wss://` from the deployed dashboard (watch the DAG animate on the deployed URL, not just localhost).
- [ ] Render free tier: ping the tower URL right before submitting (cold starts) and note in README that first load may take ~30s.
- [ ] No login required — so no test credentials needed; state that in the form if asked.

---

## HackerEarth form walkthrough

1. Log in to HackerEarth with the registered account (Abhishek Maurya — already registered ✅).
2. Open the **Microsoft Build AI Hackathon** challenge page → **Submissions** tab → **Submit** (or "Update submission" if a draft exists).
3. Fields (typical layout — adapt to actual form):
   - **Team name**: `ControlTower` (must match the deck filename prefix).
   - **Theme**: select **`AI-Powered Production Function: Reinventing Work`** — pick ONE; this is ours. (Swarms/Security are mentioned only inside the deck as supporting capabilities — do NOT pick them on the form.)
   - **Project title**: `ControlTower — Mission Control + Governance for AI Agent Fleets`.
   - **Short description** (have ready, ~50 words): *"An event-sourced control plane for fleets of AI agents: live DAG observability, per-agent cost metering, policy gates with HMAC capability tokens, prompt-injection blocking, human approval queues, budget kill-switches, and a hash-chained audit log. Built on Microsoft AutoGen + GitHub Models."*
   - **Deck upload**: `ControlTower_Deck.pdf` (≤20 MB).
   - **Video URL**: the unlisted `https://youtu.be/…` link.
   - **GitHub URL**: public repo link.
   - **Live/demo URL**: Vercel dashboard link.
4. **Click the final Submit button** — saving a draft is NOT submitting. Screenshot the confirmation screen/email.
5. Re-open the submission page after 5 minutes and confirm it shows "Submitted".

---

## Final-hour timeline — Jun 14 (IST)

| Time | Action | Owner |
|---|---|---|
| by 4:00 PM | Screenshots captured from deployed app → pasted into deck HTML → PDF exported & verified (10 pages, <20 MB) | Abhishek |
| 5:00 PM | Repo final pass: README disclosure, public visibility, secret scan, tests note | Abhishek |
| **6:00 PM** | **DEPLOY FREEZE.** No more pushes to Render/Vercel. Smoke-test the live URL one last time (incognito, Run demo end-to-end) | Abhishek |
| 6:30 PM | Record the video against the frozen deployment (2 rehearsals + 1–2 takes per VIDEO_SCRIPT.md checklist) | Abhishek |
| 7:30 PM | Review final cut at full volume; remux/trim if needed; confirm ≤3:00 and ≥720p | Abhishek |
| **8:00 PM** | **Upload to YouTube (unlisted).** Wait for HD processing; test link in incognito | Abhishek |
| 8:30 PM | Fill HackerEarth form with all 4 links/files; double-check theme selection | Abhishek |
| **9:00 PM** | **SUBMIT.** Screenshot confirmation. Verify submission state after 5 min | Abhishek |
| 9:00–11:59 PM | Buffer for upload failures / form surprises only. Do not "improve" anything after submitting | — |

### Panic fallbacks
- **YouTube upload fails / throttled** → upload to a second YouTube account or Vimeo (only if the form accepts non-YouTube; otherwise hotspot from phone and retry — file is small at ~8000 Kbps × 3 min ≈ 180 MB).
- **PDF >20 MB** (screenshot bloat) → re-export screenshots as JPEG quality 80 before embedding, or print at Scale 100 with images downscaled to 1280px wide.
- **Render down at record time** → record against localhost with `CT_MOCK=1` (URL bar hidden in fullscreen, per script) — the rule requires a live walkthrough of the working prototype, which localhost satisfies; the live URL deliverable is checked separately.
- **HackerEarth form rejects something at 8:55 PM** → submit with what passes, then use "Update submission" if the platform allows edits before the deadline.

# RoktoDoot (রক্তদূত)

**An Agent-Based Emergency Blood Coordination System for Bangladesh**  
*CSE327 Software Engineering Project — North South University*

RoktoDoot coordinates urgent blood donations by turning free-text or voice requests in **Bangla, English, or Banglish** (*"Dhaka Medical e O+ lagbe, 2 bag, aj raate"*) into verified, geo-targeted donor outreach. Cooperating agents score request authenticity, rank eligible donors, contact them in widening geographic waves, fall back to nearby blood banks if needed, send real-time Gmail and in-app alerts, and stream progress on a live escalation map.

> **Disclaimer:** RoktoDoot coordinates volunteer donors. It is not a medical device and provides no medical advice. All donors, phone numbers, and blood banks in the seeded demo dataset are simulated.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Presentation Layer (Next.js 14 PWA)"]
    UI["Pages: Home, Request, Donor, Admin, Settings"]
    MAP["Live Escalation Map (Leaflet + WebSocket)"]
    BOT["Floating AI ChatBot + Voice + AgentDriver"]
  end

  subgraph Server["Application & Agent Layer (FastAPI)"]
    API["REST API + JWKS Auth + Rate Limiting"]
    WS["WebSocket Stream (1.5s snapshots)"]
    AGENTS["7 Agents: Intake, Trust, Matching, Outreach, Follow-up, Chat, UI"]
    WORKER["Background Worker (Wave Deadlines & Cooldowns)"]
    SPEECH["Speech Service (Edge TTS + Gemini TTS Fallback)"]
  end

  subgraph Data["Data & External Services"]
    DB[("Supabase PostgreSQL / SQLite")]
    AUTH["Supabase Auth (Google OAuth 2.0)"]
    LLM["Google Gemini API (NLU Only)"]
    MAIL["Gmail SMTP / Resend (HTML Emails)"]
    OSM["OpenStreetMap & Nominatim"]
  end

  UI & BOT -->|HTTPS| API
  MAP -->|WSS| WS
  API --> AGENTS & SPEECH
  WORKER --> AGENTS
  AGENTS & WS --> DB
  API -.Verify JWT.-> AUTH
  AGENTS -.Schema-Validated NLU.-> LLM
  AGENTS --> MAIL
  API -.Cached Geocode.-> OSM
```

---

## Request Lifecycle & Wave Escalation

```mermaid
flowchart LR
  REQ["Text / Form / Voice"] --> INTAKE["Intake Agent<br/>(Parse & Confirm)"]
  INTAKE --> TRUST{"Trust Agent<br/>Score 0-100"}
  TRUST -->|"< 30"| REJ["REJECTED"]
  TRUST -->|"30-59"| HELD["HELD<br/>(Admin Review)"]
  HELD -->|Approve| W1
  HELD -->|Reject| REJ
  TRUST -->|">= 60"| W1["Wave 1 (5 km)<br/>Top 5 Donors"]
  W1 -->|Timeout / Decline| W2["Wave 2 (10 km)<br/>Next 15 Donors"]
  W2 -->|Timeout / Decline| W3["Wave 3 (25 km)<br/>All Eligible"]
  W3 -->|Timeout / Decline| BANK["Blood Bank Fallback"]
  W1 & W2 & W3 & BANK -->|Donor Accepts| ACC["ACCEPTED<br/>(Contact Revealed)"]
  ACC -->|Confirm Donation| FUL["FULFILLED<br/>(120-Day Cooldown)"]
```

---

## Key Features

- **Multilingual Intake & AI ChatBot (`POST /chat`):** Understands Bangla, English, and Banglish via Gemini (`gemini-3.8-flash`) with deterministic rule fallback (`rule_parser.py`). The floating ChatBot can create requests, onboard donors step-by-step, check status, and visibly drive/fill forms on screen (`ui.py` + `agentDriver.ts`).
- **Voice Input & Neural Read-Aloud (`POST /chat/speak`):** Supports voice input via Web Speech API and natural Bangla (`bn-BD-NabanitaNeural`) / English (`en-US-JennyNeural`) read-aloud via **Microsoft Edge Neural TTS** with Gemini TTS fallback.
- **Live Escalation Map (`WS /ws/requests/{id}`):** Interactive Leaflet + OpenStreetMap view showing widening search rings, countdown timer, anonymized donor dots (~1 km rounding), event timeline, and acceptance confetti.
- **GPS Donor Onboarding (`GET /geo/reverse`):** *"Use my location"* GPS pin and cached OpenStreetMap Nominatim reverse geocoding to auto-fill area names.
- **Real-Time Email & In-App Alerts:** Asynchronous bilingual HTML emails via Gmail SMTP (or Resend) plus automatic Welcome Emails on first sign-in, respecting each user's `email_alerts` preference.
- **Settings & Themes (`/settings`):** Light, Dark, and High-Contrast themes, font scaling, reduced motion, assistant autonomy modes (`auto` / `ask` / `guide` / `manual`), and instant English/Bangla switching.
- **Federated Auth & Admin Moderation (`/admin`):** Google OAuth 2.0 via Supabase (verified with JWKS), trust score gauge, held-request queue, audit logs (`request_events`), and analytics.

---

## The Cooperating Agents

| Agent | Module | Responsibility | Technique |
|---|---|---|---|
| **Intake** | `agents/intake.py`, `rule_parser.py` | Extracts blood group, units, hospital, deadline, urgency, and phone; asks follow-ups | Gemini + Pydantic `LLMParse`; rule-based fallback |
| **Trust** | `agents/trust.py` | Scores requests `0–100` to publish (`>=60`), hold (`30–59`), or reject (`<30`) | Weighted rules in `rules.json` + explanation |
| **Matching** | `agents/matching.py` | Filters by compatibility, 120-day cooldown, availability, opt-out, and 3/week cap; ranks donors | Bounding-box SQL, haversine distance, weighted score |
| **Outreach** | `agents/outreach.py`, `orchestrator.py` | Contacts donors in widening waves, escalates on timeout/decline, lists blood banks | LangGraph + restart-safe DB worker |
| **Follow-up** | `agents/followup.py` | Confirms donation, starts cooldown, sends thanks & eligibility reminders, expires at 24h | Background worker + bilingual templates |
| **Chat** | `agents/chat.py` | Multi-turn assistant for requests, donor onboarding, status, pause, blood banks, and Q&A | Fast-path rules (`<4 ms`) + cached Gemini NLU |
| **UI Planner** | `agents/ui.py` | Generates visible step-by-step browser actions for form filling and navigation | `ui.py` + `agentDriver.ts` |

> **Design Principle:** The LLM is used strictly for language understanding and fallback TTS. Every eligibility, ranking, trust threshold, and wave escalation decision is deterministic in `backend/app/rules.json`.

---

## Repository Structure

```text
backend/
  app/
    agents/        intake, trust, matching, outreach, followup, chat, ui, orchestrator
    routers/       auth_routes, me, donors, requests, admin, chat, ws, misc, dev
    rules.json     compatibility matrix, cooldown, ranking weights, waves, trust thresholds
    speech.py      Edge TTS neural voices + Gemini TTS fallback
    notify.py      in-app alerts + Gmail SMTP / Resend bilingual HTML emails
  tests/           149 pytest tests (agents, parser accuracy, auth, API, email/geo, chat/UI)
frontend/
  src/
    app/           /, /login, /request/new, /requests, /requests/[id], /donor, /donor/inbox, /admin, /notifications, /settings
    components/    ChatBot, EscalationMap, LocationPicker, Nav, SettingsSync, Material 3 UI
    lib/           api, agentDriver, i18n, settings, supabase, types, useRequestMap
  src/__tests__/   Vitest component tests
  e2e/             Playwright end-to-end tests
docs/              architecture, design, parser-accuracy, demo-script, updates
start.sh / stop.sh One-command macOS/Linux dev launcher
```

---

## Run It Locally

### Quick Start (macOS / Linux)
After completing the initial setup below, start both servers together with:
```bash
./start.sh    # Press Ctrl+C to stop, or run ./stop.sh
```

### Manual Setup (Python 3.11+ & Node 20+)

**1. Backend**
```bash
cd backend
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env
python -m app.seed            # 16 Dhaka hospitals, 6 blood banks, 200 simulated donors
uvicorn app.main:app --reload
```
API docs: <http://localhost:8000/docs> *(Set `SECONDS_PER_MINUTE=3` in `backend/.env` for fast 30-second demo waves.)*

**2. Frontend**
```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev
```
Open <http://localhost:3000>. Without Supabase keys, `/login` provides a **Demo login** (`requester@demo.roktodoot.org`, `admin@demo.roktodoot.org`, `donor001@demo.roktodoot.org` … `donor200@…`).

**Docker:** `docker compose up --build` starts PostgreSQL, FastAPI, and Next.js together.

---

## Optional Integrations

- **Google Login (Supabase):** Enable Google under **Authentication → Providers** in Supabase (`https://<project>.supabase.co/auth/v1/callback`), add `http://localhost:3000/auth/callback` to Redirect URLs, and set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_URL`, and `ADMIN_EMAILS`.
- **Email Alerts (Gmail SMTP):** Enable 2-Step Verification on the sender Gmail account, create an App Password at <https://myaccount.google.com/apppasswords>, and set `SMTP_USER` and `SMTP_PASSWORD` in `backend/.env` (`@demo.roktodoot.org` accounts are skipped).

---

## Tests

```bash
cd backend && pytest --cov=app                                        # 149 tests
TEST_DATABASE_URL=postgresql://user:pass@localhost/roktodoot_test pytest

cd frontend && npm test                                               # Vitest component tests
npm run test:e2e                                                      # Playwright E2E
```

---

## API Overview

| Method and Path | Purpose |
|---|---|
| `POST /auth/dev-login`, `GET /auth/config` | Demo login (development only) & auth config |
| `GET/PATCH /me`, `POST /me/phone/verify` | Profile, `email_alerts` toggle & demo phone verification (`123456`) |
| `POST/GET/DELETE /donors`, `/donors/me`, `/availability` | Donor profile, pause/resume, opt out & delete |
| `GET /donors/inbox` | Open requests this donor can answer (phone hidden until accept) |
| `POST /requests`, `PATCH /requests/{id}`, `/confirm` | Create from text/form, edit parsed details, confirm |
| `GET /requests/{id}`, `GET /requests/mine` | Request details (donor phone revealed only after accept) |
| `GET /requests/{id}/map`, `WS /ws/requests/{id}?token=` | Live escalation map snapshot & WebSocket stream |
| `POST /requests/{id}/respond`, `/fulfil`, `/cancel` | Donor accept/decline, donation confirmed, cancel |
| `GET /admin/requests?status=HELD`, `/decision`, `/events`, `/stats` | Admin moderation, audit log, analytics |
| `GET /geo/reverse?lat=&lng=&lang=` | Cached OpenStreetMap Nominatim area lookup |
| `POST /chat`, `POST /chat/speak` | AI ChatBot assistant & neural TTS voice audio |

---

## Team & Contributions

| Member | GitHub | Area | Key Contributions |
|---|---|---|---|
| **Shamim** | [`slowpokeTLE`](https://github.com/slowpokeTLE) | Frontend & UX | Donor/Request/Admin UIs, Material 3 motion & animations, Conversational Chat & UI-Action Planner agents (`chat.py`, `ui.py`), Vitest & Playwright tests |
| **Konokuzzaman** | [`konokuzzaman`](https://github.com/konokuzzaman) | Backend & DevOps | Core REST/WebSocket APIs, Outreach/Follow-up orchestrator, Live Escalation Map & geolocation UI, Floating ChatBot & Settings/Theme UI, CI/CD & deployment |
| **Wahiduzzaman Mahin** | [`wahiPP`](https://github.com/wahiPP) | AI Agents & Integration | Intake, Trust & Matching agents, Auth/DB foundation, Gmail SMTP & Welcome emails, `/geo/reverse` caching, Edge TTS neural voice (`speech.py`), Account Settings API, Pytest suite |

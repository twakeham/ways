# Demo: New Starter Onboarding

A realistic set of Ways for demonstrating Ways — especially **sub-flows** — and a base to extend as new features are built.

```powershell
npm run dev          # in one terminal
npm run seed:demo    # in another: creates or updates the demo
```

The script ([scripts/seed-demo-onboarding.mjs](../scripts/seed-demo-onboarding.mjs)) signs in as `admin@example.com` (override with `SEED_EMAIL`, `SEED_PASSWORD`, `WAYS_URL`), creates the folders, group and Ways if they don't exist, and **publishes directly** (as an admin). It is safe to re-run: unchanged Ways are left alone; changed ones get a new version. When a new feature lands, extend the demo there so it stays a showcase.

## What it contains

```
People & Culture
├── Onboarding
│   └── New Starter Onboarding            ← start here (followers can see this)
└── Onboarding building blocks            ← hidden from followers; "Onboarding team" can edit
    ├── Create system accounts
    ├── Set up IT equipment
    ├── Building access & induction
    │      └── calls: Warehouse safety induction   (nested sub-flow)
    └── Warehouse safety induction
```

```mermaid
flowchart TD
  A([New starter onboarding]) --> B[/New starter details/] --> C[Send the welcome email]
  C --> D[[Create system accounts]] --> E{Employee or contractor?}
  E -->|Employee| F[[Set up IT equipment]]
  E -->|Contractor| H
  F -->|Equipment ready| H[[Building access & induction]]
  F -->|Equipment on order| G[Arrange a loan device] --> H
  subgraph First day
    I[/Assign a buddy/] --> J[First-day plan]
  end
  H --> I
  J --> K[Onboarding summary] --> L([Onboarding complete])
```

## Features it shows

| Feature | Where |
|---|---|
| **Sub-flows** — chart switches, breadcrumb, return to the parent | All three link-icon steps in *New Starter Onboarding* |
| **Nested sub-flows** (3 levels) | *Building access & induction* → *Warehouse safety induction* (choose **Warehouse**) |
| **Parameters from parent variables** (locked, "Provided by …") | *Create system accounts* receives name, department and start date; *Building access* receives the site |
| **Fixed-value parameter** | *Set up IT equipment* is always given `needs_monitor = true` (policy: every employee gets a monitor) — so the monitor step always appears |
| **Return values**, incl. `outcome` | `accounts_status`, `username`, `equipment_status`, `device`, `access_status` — used in the *Onboarding summary* table and the loan-device step |
| **Exits matched to outcomes** | *Set up IT equipment* → **Equipment ready** continues; **Equipment on order** goes to *Arrange a loan device* |
| **Access through the parent** | Followers can't see the building-blocks folder, yet run those Ways inside onboarding |
| Automatic decisions (rules) | *Employee or contractor?*, department-specific systems, Mac/Windows build, monitor needed, site routing |
| Manual decision | *Is the device in stock?* |
| Groups (subgraphs) | *First day* (parent), *Build the device* (equipment) |
| Templates `{{…}}` | Welcome email, loan-device warning, first-day plan, summary |
| Inputs of every common type | text, select (radio), date, boolean, optional fields |
| Checklists (required and optional) and callouts | Most steps |
| **Annotated screenshot** — numbered markers, boxes, highlight, arrow, text; badges in the text link to markers; lightbox zoom | *Create system accounts → Create core accounts* |
| Node styles and icons | Coloured steps; sub-flows in violet |
| Continue where you left off | Enabled on *New Starter Onboarding* |
| Periodic review | *New Starter Onboarding* reviewed every 12 months |
| Readable links and deep-link prefill | See below |

## Demo script

1. **Library → People & Culture → Onboarding → New Starter Onboarding.** Point out *Copy link ▾ → Link to run*.
2. **Start** with **Warehouse / Employee** to see every level:
   - *Create system accounts*: name, department and date are locked; *Operations* skips department tools. On *Create core accounts*, hover the numbered badges in the instructions to highlight the markers on the screenshot, and click the screenshot to zoom.
   - *Set up IT equipment*: choose **Mac**, **In stock** — the monitor step appears because the parent supplies `needs_monitor`.
   - *Building access & induction* → *Warehouse safety induction*: a three-level breadcrumb. Click a parent crumb to view its chart read-only.
   - Try **Back** from the first step of a sub-flow (leaves it) and from the step after a sub-flow (goes back into it).
   - The completion summary nests each sub-flow's steps.
3. Run again as a **Contractor** at **Remote**: equipment is skipped and access ends with *No access needed*.
4. Choose **Needs ordering** for the device: the run comes back via the **Equipment on order** exit to *Arrange a loan device*.
5. **Deep link with prefill** (skips typing the details):

   ```
   /ways/people-culture/onboarding/new-starter-onboarding/run?employee_name=Sam%20Lee&role_title=Warehouse%20coordinator&department=Operations&employment=Employee&start_date=2027-01-11&site=Warehouse&manager=Priya%20Shah
   ```

6. **Authoring**: open *New Starter Onboarding* in the editor and select a sub-flow step to show the Way picker, parameters, return values and outcome exits. Open *Create system accounts* → *Create core accounts* and click **Edit annotations** to show the annotation editor (try **Redact** on the password field). Sign in as `follower@example.com` to show the building blocks are hidden.

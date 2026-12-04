# Ways — Product & Technical Specification

> Version 0.1 (draft) · 2026-12-01

## 1. Overview

**Ways** is a web application for building and following guided process flows.

- **Authors** design a flow visually as a flowchart (decisions, subgraphs, labelled edges) and attach rich content to each step.
- **Followers** run a flow: the flowchart is shown on the **left**, and the current step's content (text, screenshots, callouts, inputs, checklists, decision buttons) is shown on the **right**. Followers progress step-by-step and the chart highlights where they are.

Typical uses: onboarding, IT troubleshooting, SOPs, compliance procedures.

## 2. Users & Roles

| Role | Capabilities |
|---|---|
| **Follower** | Browse/search published Ways they can access; start, pause, resume, and export runs. |
| **Author** | Everything a Follower can do + create/edit drafts, submit for review, view run history/analytics for Ways they own. Can edit in folders where authors have edit access (the default) — and anyone, Author role or not, can create/edit Ways in folders where they or one of their groups are granted *Create & edit* (§7). |
| **Approver** | Review submitted drafts, approve (publish) or reject with comments. Cannot approve own submissions. |
| **Admin** | All of the above + user management, folder permissions, system settings. Admins are implicitly Approvers. |

A user may hold multiple roles. Folder-level permissions further restrict visibility (§7).

## 3. Deployment & Auth

- Self-hosted, **single-tenant**, **no containers**. Runs as a single Node.js process (API also serves the built SPA) against PostgreSQL.
  - **Development**: `embedded-postgres` (npm-managed Postgres binaries, data in `./.data/pg`) — no installs required beyond Node.
  - **Production**: native PostgreSQL 16 install or managed Postgres via `DATABASE_URL`; run under a process manager (Windows Service via NSSM, systemd, or PM2).
  - **File storage**: pluggable driver — `local` (default, `./.data/assets`) or `s3` (any S3-compatible service) via env config.
- Phase 1: **email + password** (argon2id hashing), session cookies (HttpOnly, SameSite=Lax), password reset by email token.
- Phase 3: **OIDC SSO** (Entra ID, Google, generic OIDC), with role mapping from claims.
- First-run setup wizard creates the initial Admin.

## 4. Core Concepts

| Concept | Description |
|---|---|
| **Way** | A process flow. Has metadata (title, description, folder, tags, owner) and versions. |
| **Draft** | The single editable working copy of a Way. |
| **Version** | Immutable published snapshot (`v1`, `v2`, …) of the flow graph + content. |
| **Node** | A flowchart element (§5.1). |
| **Edge** | A directed connection between nodes with optional label & condition. |
| **Run** | One follower's traversal of a specific Version, persisted and resumable. |
| **Variable** | A named value captured from an input field, usable in rules and templates. |

## 5. Flow Model

### 5.1 Node types

| Type | Purpose | Notes |
|---|---|---|
| **Start** | Entry point | Exactly one per Way. Has content (intro). |
| **End** | Terminal | One or more. Has an **outcome label** (e.g. "Resolved", "Escalated") and optional content. |
| **Step** | Content-only step | Exactly one outgoing edge (unlabelled → "Next" button). |
| **Decision** | Branch point | Mode **manual** (follower clicks an option; options = outgoing edge labels) or **automatic** (first edge whose condition evaluates true; a **default** edge is required). |
| **Input** | Form-focused step | Defines input fields; values become variables. One outgoing edge. |
| **Sub-flow** | Calls another Way, like a function call | References a Way; the **latest published version at the moment the follower enters** is used. Optional parameter mapping in and return-value mapping out (§5.7). Exits: one plain connection, or labelled connections matched to the called Way's End outcomes. |
| **Group** | Visual container (subgraph) | Holds other nodes; collapsible; has a title and colour. Not visited by followers. Groups may nest. |
| **Note** | Annotation | Canvas-only sticky note; never visited. |

Any visitable node (Start, End, Step, Decision, Input) may contain **content blocks** (§6), so a Decision can explain the choice before showing the buttons.

### 5.2 Edges

- `source`, `target`, optional `label`, optional `condition` (automatic decisions), optional `isDefault`.
- Rendered with label on the edge in the chart; label is used as the decision button text.
- Edge styling: in auto layout, connectors follow the layout engine's orthogonal routes (rounded corners) with labels sitting on the line (space is reserved for each label, so labels never overlap), and tiny sideways steps the router leaves in otherwise straight lines are straightened out; lines converging on one node take the lanes matching the side they arrive from, so they don't cross; in manual layout, smooth-step routing. Taken path rendered bold in the runner.

### 5.6 Layout

Each Way has a **layout mode**, switchable in the editor toolbar. It is a **Way setting, not versioned**: switching it saves immediately (no review or publishing needed) and applies at once to every version of the Way wherever it's shown, including runs already in progress. Positions are still versioned with the graph, so *Manual* shows each version's saved positions.

- **Auto (default)**: the chart is arranged automatically everywhere (editor, runner, review, version browser) and recomputed whenever the structure changes (nodes, connections, labels, grouping, collapse). Rules:
  - all nodes share one width; every node connects from its top-centre (in) and bottom-centre (out);
  - node titles are never truncated: a node grows vertically to fit its wrapped title (decision diamonds grow taller; End outcomes sit under the title), and the layout reflows when a title change alters a node's height;
  - a step's successor sits directly beneath it, centred;
  - a decision's options fan out evenly beneath it, left-to-right in the order they were created, with the decision centred above — this order is enforced, so collapsing/expanding a group never reorders the branches around it;
  - nodes follow flow order from Start (depth-first), so loop-back connections route around the side instead of reordering the chart;
  - groups wrap their contents; collapsed groups become a single node and connections attach to it. Connections that a collapsed group merges onto the same visible start and end are drawn as **one** connection: labelled with their shared label or "N paths" (hovering lists the individual labels); in the runner, if one of them was taken it is drawn as taken and labelled "<taken label> +N". Bundled connections can't be selected in the editor — expand the group to edit them.
  - Collapsing or expanding a group (editor, runner, review, Browse steps) keeps that group where it was on screen; if the expanded group would overflow the view, the view shifts so as much of it as fits is visible, header first. In the runner this counts as the follower moving the view (no re-centring until the next transition).
  Authors can still drag a node onto/off a group to change grouping; other drags snap back.
- **Manual**: node positions are stored and dragged freely; **Tidy up** applies the auto rules once.

### 5.3 Variables, rules & templating

- Each input field has a `key` (identifier, unique within a Way) and a type: `text`, `textarea`, `number`, `select`, `multiselect`, `boolean`, `date`, `email`.
- Field options: label, help text, required, default, validation (min/max, regex, options list).
- **Conditions** use a safe expression language (no `eval`), e.g.:
  - `os == "Windows" && version >= 11`
  - `cost > 1000 || urgent`
  - `"vpn" in issues`
  Operators: `== != < <= > >= && || ! in` (also `and`/`or`/`not`), parentheses, array literals (`os in ["Mac", "Linux"]`), string/number/boolean literals. Implemented as a small hand-written parser/evaluator in `packages/engine` (no `eval`).
- **Templating**: `{{key}}` in rich text and callouts is replaced with the variable's value (HTML-escaped). Unknown keys render as an empty placeholder and are flagged by the validator.
- Built-in variables: `{{user.name}}`, `{{user.email}}`, `{{run.startedAt}}`.

### 5.4 Checklists

- A content block of checklist items, each `required` or optional.
- If any required item is unticked, the step's Next/decision buttons are disabled.
- Ticked state is stored in the run.

### 5.5 Validation (on save, and blocking on submit)

- Exactly one Start; at least one End; all visitable nodes reachable from Start; every non-End visitable node has ≥1 outgoing edge.
- Step/Input: exactly one outgoing edge. Manual Decision: ≥2 outgoing edges, all labelled, labels unique. Automatic Decision: exactly one default edge; all other edges have parseable conditions.
- Conditions reference only defined variable keys (warning if a variable may be unset on some path).
- Input keys unique; sub-flow references exist and are published; no sub-flow recursion cycles (A → B → A); mappings that refer to a variable or outcome the called Way's latest version no longer has are **warnings**.
- Errors block submission; warnings are shown but allowed.

### 5.7 Sub-flows (function-call model)

- **Choosing the Way**: the Sub-flow node's properties have a **Way picker** (search title/folder; published Ways only, not the Way itself) and an **Open** link. The node title defaults to the called Way's title (editable). The palette has a **Sub-flow** button; Mermaid `[[Title]]` imports as a Sub-flow node with no Way chosen (a validation error until one is picked).
- **Parameters** (rows added on demand with **+ Add input**): pick a variable of one of the called Way's input fields, then its source — a **fixed value** (typed to the field: option list, number, …) or a **parent variable** (picked from the parent's input fields; warning on type mismatch). Supplied inputs are pre-answered and **locked** in the sub-flow ("Provided by <parent Way>"). Inputs not listed are asked of the follower as normal.
- **Return values** (rows added with **+ Add return value**): pick a sub-flow variable or **`outcome`** (the End reached) and the parent variable to assign it to (existing or new name). New names become available to the parent's decision rules and `{{templates}}`. Unlisted variables stay private to the sub-flow.
- **Exits**: one unlabelled connection (continue after the sub-flow), or several labelled connections; the properties list the called Way's End outcomes with **Create connections for outcomes**. On return, the connection whose label matches the outcome (case-insensitive) is taken automatically; with no match the follower chooses.
- **Breaking changes** in the called Way never block its publishing; the parent shows validation warnings next time it's opened.

## 6. Step Content

Content is stored as a TipTap/ProseMirror JSON document with custom node extensions:

| Block | Phase | Details |
|---|---|---|
| Rich text | 1 | Headings, bold/italic, lists, links, inline code, code blocks (syntax highlighted), tables. |
| Images / screenshots | 1 | Upload, drag-drop, **paste from clipboard**; caption, alt text; click to zoom (lightbox). |
| Image annotation | 2 *(built)* | See §6.1. |
| Callouts | 1 | `info`, `tip`, `warning`, `danger` styles. |
| Embedded video / links | 1 | YouTube/Vimeo/MP4 embeds via allowlist; link cards. |
| File attachments | 1 | Any file up to configurable limit (default 50 MB); download link with icon & size. |
| Checklists | 1 | §5.4. |
| Input fields | 1 | §5.3; may appear in any visitable node, not only Input nodes. |
| Decision buttons | 1 | Auto-rendered from outgoing edge labels for manual decisions (not authored as a block). |

Assets are stored via the storage driver (local disk by default, optional S3) and served through the API with permission checks (`GET /assets/:id` streams the file after authorisation).

### 6.1 Image annotation

- **Editing**: selecting an image in the step editor shows **Annotate** (or **Edit annotations**), which opens a full-screen editor. Tools: select, arrow, rectangle, ellipse, freehand pen, text label, **numbered marker**, highlight (translucent box), **redact** and **crop**; 8 colour presets and three thicknesses (changing them also restyles the selected shape). Shapes can be selected, moved, resized (box corners, arrow ends) and deleted; double-click text to edit it. Undo/redo, and shortcuts: V A R E P T N H X C, Delete, Ctrl+Z / Ctrl+Y, Esc. Saving is one undo step in the step editor.
- **Storage**: annotations are **editable shapes** stored on the image node (`attrs.annotations = { w, h, crop, shapes[] }`, coordinates in the image's own pixels) and drawn as an SVG overlay, so they stay crisp at any size. Crop is non-destructive (a view onto the original).
- **Redact is permanent**: on save, redacted areas are blocked out in a **new copy** of the image (rendered in the browser and uploaded); the step then uses the copy, so the hidden details can't be recovered from the file.
- **Numbered markers** number themselves in placement order (renumbering if one is removed). The step editor's **marker** button inserts an inline numbered badge into the text; for followers, hovering a badge highlights the matching marker on the screenshot and vice versa.
- **Followers** see the annotated image; clicking it opens a **lightbox** with zoom (buttons, Ctrl+wheel, +/−, double-click). Annotations can't be hidden.
- **Reviews** show changed screenshots before → after; bundles carry annotations.

## 7. Organisation, Search & Access

- **Folders** (nested to any depth) and **tags**.
- Each folder has a **name**, short **description**, square **icon** (uploaded image; fallback: coloured tile with a generic icon — used later by a visual process browser), an **owner**, an optional **default periodic-review interval** (§9.1, inherited by subfolders), and permissions.
- **Folder administration** (*Admin → Folders*): tree view; create folder/subfolder, rename, edit description/icon/owner/review default, set permissions, drag to move under another folder or reorder among siblings, **archive** (hides the folder, its subfolders and their Ways; in-progress runs can complete) and **restore**. Admins can administer every folder; a folder's **owner** and its **managers** can administer that folder and its subtree (including creating subfolders). The Library sidebar keeps its quick "new folder/subfolder" and permissions shortcuts.
- **Per-folder permissions**, presented as three sections, each listing users, groups or everyone:
  1. **View & run** Ways.
  2. **Create & edit** Ways — membership alone is enough (no Author role needed).
  3. **Manage** the folder (the owner always can): rename, icon, subfolders, permissions, archive.
  Higher sections include the lower ones. Grants are additive from a folder up through its ancestors; a folder can **break inheritance** ("Don't inherit from parent"), in which case only its own grants (and those of descendants) apply. If the chain reaches the top without a break, the default applies: everyone can view, users with the Author role can create & edit. Admins can manage everything.
- Approvers can open unpublished Ways in folders they can view (needed to review them).
- Followers see only **published** Ways in folders they can view.
- **Full-text search** (PostgreSQL `tsvector`) over title, description, tags, and published step content; results filtered by permission.
- **Readable links**: `/ways/{folder path}/{way}`, built from names: lowercased, accents removed, runs of anything other than letters and numbers become a single `-` (e.g. Council › Waste › "Book a Hard-Waste Collection!" → `/ways/council/waste/book-a-hard-waste-collection`). A folder's link (`/ways/council/waste`) opens it in the Library. Matching is case-insensitive.
  - **No clashes**: a folder or Way can't be created, renamed, moved or imported if its slug matches another folder or Way in the same parent (imports can be given a new title), and every name needs at least one letter or number.
  - **Renames and moves** keep old links working: the previous path is remembered and redirects (including everything under a renamed folder and trailing actions like `/run`); a live folder or Way with that path takes precedence.
  - The app links with readable paths; `/w/{wayId}` and `/folders/{id}` links switch to the readable link. Links to things the user can't see show "Link not found".
- **Deep links**: `/ways/{…}/{way}` or `/w/{wayId}` (start or resume), `/ways/{…}/{way}/run` or `/w/{wayId}/run` (always starts a new run; query parameters prefill input fields by variable name, e.g. `?os=Mac&apps=Teams&apps=Slack` — values are coerced to the field type and invalid or unknown ones ignored; signed-out users sign in first and continue to the run), `/w/{wayId}/v/{version}`, `/w/{wayId}/step/{nodeId}` (preview a specific step).

### 7.1 Way details (Authoring panel)

The Way page's Authoring panel shows the Way's details inline (replacing the Details dialog):
- Title, description, folder, tags, owner — editable by anyone with Create & edit on the folder; take effect immediately (no approval), audited.
- **Review** block: interval (*Use folder default (N months)* / N months / *No periodic review*), responsible party (the **owner** by default, or a named **user**, or a **group** — any member can act), read-only status (last approved, next due, *Due soon* / *Overdue* badge), and **Start periodic review** (§9.1). Changes to the interval or responsible party are submitted as a **settings-change review** and take effect only once an approver approves (no self-approval).
- Followers see a read-only summary: description, tags, owner, last reviewed date.

## 8. Authoring Experience

### 8.1 Editor layout

- **Left/centre: canvas** (React Flow): node palette, drag to add, connect handles, edge label editing inline, multi-select, copy/paste, undo/redo, snap to grid, minimap, zoom controls.
- **Layout**: automatic by default with a per-Way Auto/Manual toggle (§5.6), computed with ELK.js (layered, top-down).
- **Right: properties panel** with two tabs for the selected node/connection:
  - **Properties**: title, type-specific settings, content editor (TipTap), conditions.
  - **Style** (stored in `node.style` / `edge.style`, versioned and diffed like other changes; exported to Mermaid as `style`/`linkStyle`):
    - Nodes: icon (curated searchable set; *Default* = type icon, *No icon*), colour presets from a palette of **soft** (translucent tint, theme text colour — works in light and dark mode) and **solid** (strong fill, white text) swatches, custom border / background (with opacity) / text-and-icon colours, border pattern (solid, dashed, dotted) and width (1–4px), corners (rounded, square, pill) where the shape allows, bold title, and reset.
    - Connections: line colour (palette or custom) and pattern (solid, dashed, dotted).
  The divider between canvas and panel is draggable (also arrow keys; double-click resets) and the width is remembered per user/browser. The runner's flowchart/content divider works the same way.
- Connectors are drawn 2.25px wide (4px for the runner's taken path) with 16px rounded corners.
- **Groups**: drag nodes into/out of group; collapse/expand on canvas.
- **Preview mode**: run the draft in the runner UI without persisting a run, with a variable inspector.
- Autosave of draft (debounced) with save-status indicator.

### 8.2 Mermaid import/export

- **Export**: generate `flowchart TD` with nodes (`[ ]` step, `{ }` decision, `([ ])` start/end, `[[ ]]` sub-flow), `subgraph` for groups, `-->|label|` for edge labels. Content is not exported (titles only); optional "export with content as JSON".
- **Import**: parse Mermaid flowchart into nodes/edges/groups, map shapes to node types (`{}` → Decision, first node → Start if none designated, sinks → End), then run auto-layout. Unsupported syntax produces warnings, not failure.
- Native lossless format: **Ways bundle** (`.ways.json`) export/import: a single JSON file containing metadata, the graph, and assets (base64), with asset ids remapped on import.

### 8.3 Edit locking

- Opening a draft for edit acquires a lock (heartbeat every 30s, expires after 2 min without heartbeat).
- Others see "Being edited by X" and get read-only view. Admins can break a lock.
- Drafts are locked while **in review** (§9).

### 8.4 Comments *(Phase 2)*

- Threaded comments on a node (pinned in canvas), resolvable; @mentions trigger notifications.

## 9. Versioning & Approval Workflow

```
Draft ──submit──▶ In Review ──approve──▶ Published vN (immutable)
  ▲                   │
  └──reject(comments)─┘          withdraw (by author) → Draft
```

- Each Way has one **Draft** and 0..n **Versions**.
- **Submit for review**: requires validation to pass; locks the draft; optional submission note.
- **Review screen** (Approver): **visual diff** against the current published version.
  - Graph diff: nodes/edges added (green), removed (red), changed (amber) on a side-by-side or overlay canvas.
  - Content diff: per-node rich-text diff for changed nodes; metadata diff.
- **Approve** → creates immutable Version `vN+1`, becomes the latest published; draft unlocks and continues from the published state.
- **Reject** → requires a comment; draft unlocks and returns to Author.
- **No self-approval**: the submitter cannot approve. (Phase 3: configurable N required approvers.)
- **Admins publish without review**: in the editor, admins get **Publish** (instead of *Submit for review*); *Publish now* creates the new version immediately (restarting the periodic-review cycle), while *Submit for review instead* follows the normal flow. The same applies to admins' periodic reviews (*Sign off now* / *Publish now*, or *Send to approvers*) and review-settings changes (applied immediately). A review record approved by the admin is still kept, the version history shows "Published directly (admin)" in place of the approver, and the Way's owner is notified.
- **Restore**: Authors can reset the draft from any previous version (which then goes through approval).
- **Unpublish/Archive**: Admin/Author with manage permission can archive a Way (hidden from followers; in-progress runs can complete).
- **Notifications**: in-app (bell) in Phase 1; email in Phase 2. Events: submitted, approved, rejected, mention, lock broken.
- Full **audit log** of workflow events (who, what, when).

### 9.1 Periodic review

Published Ways can require periodic re-approval.
- **Interval**: a folder may set a default (e.g. 3/6/12/24 months or a custom number of months, or none), inherited by subfolders; a Way may override it (any number of months, or *No periodic review*). Changing a Way's interval/responsible party needs approval (§7.1).
- **Due date** = last approval (a newly published version *or* a periodic-review sign-off) + interval.
- **Responsible party**: the Way's owner by default, or a named user, or a group (any member).
- **Completing a review**: the responsible party clicks **Start periodic review** and either submits unchanged (with a note, e.g. "Reviewed — still accurate") or edits the draft first and submits. It appears in Reviews tagged **Periodic review**. An approver must sign off even when nothing changed:
  - no changes → the approver sees "No changes since vN" and **signs off**: no new version; the sign-off is recorded in the Way's history and resets the due date;
  - changes → normal visual diff; approving publishes vN+1 and resets the due date;
  - reject → comment required; the Way stays due/overdue until a later submission is approved. No self-approval.
- **Reminders** (in-app now, email once Phase 2 email lands) to the responsible party: N days before due (admin setting, default **30**), on the due date, and weekly while overdue.
- **Visibility**: *Review due soon* / *Review overdue* badges on the Way and in the Library for authors, approvers and admins. Overdue Ways are **not blocked** and followers are not told.
- **Admin → Review schedule**: every Way under periodic review with responsible party, last approved, next due and status; filter to due soon / overdue.

## 10. Runner (Follower) Experience

### 10.1 Layout

- **Left panel: flowchart** (React Flow, read-only), resizable and collapsible.
  - Whole flow shown; on opening/resuming a run and on every transition (Next, decision option, Back, automatic jump, or clicking a node to preview it) the chart smoothly pans and zooms so that node is centred at a fixed 1.25× zoom (a node inside a collapsed group centres on the group). If the follower pans/zooms the chart themselves, their view is kept until the next transition; otherwise the node stays centred when the chart pane is resized. The same applies to "Browse steps".
  - Moving to a step inside a collapsed group expands that group (and any enclosing groups); other groups keep their state, and followers can still collapse/expand groups themselves.
  - **Current** node highlighted; **visited** nodes shaded; **taken path** drawn bold; untaken branches dimmed.
  - Clicking a **visited** node navigates back to it (recorded in the run history; subsequent path is re-evaluated as the follower proceeds).
  - Clicking an **unvisited** node opens a **read-only preview** of its content (clearly marked "Preview — not part of your run"), with a "Return to current step" action. Inputs/checklists are disabled in preview.
  - Groups are shown as containers; Notes hidden by default (toggle).
- **Right panel: step content** — title, rendered content blocks, inputs, checklist, then navigation: **Back**, **Next** or **decision buttons**.
- **Header**: Way title, version, progress indicator (steps visited), breadcrumb for sub-flows, Pause/Exit, Export.
- **Mobile** (< 768px): content full-width, flowchart in a slide-out drawer.

### 10.2 Behaviour

- Starting a Way creates a **Run** pinned to the latest published Version.
- Every transition is persisted (`RunEvent`); input values and checklist state saved on change (debounced).
- **Resume**: "My runs" lists in-progress runs. Each Way has an **Allow resuming runs** detail (default **off**, saved immediately, no review): when on, the Way page shows **Continue where you left off** with the user's unfinished runs, each with a ✕ to **remove** it (after confirming, the run is marked *abandoned* — it leaves the list and *My runs › In progress* but stays in run history). When off, the list is hidden and **Start** always begins a fresh run.
- Automatic decisions resolve instantly and are shown in the path (with the rule that matched, for transparency).
- Reaching an End node completes the run with its outcome. Completed runs are read-only; **Run again** starts a new run (optional prefill of matching inputs).
- On back-navigation, entered values are kept and automatic decisions are re-evaluated (§16).
- **Sub-flows**: reaching a Sub-flow node enters the called Way (its latest published version at that moment) — a frame is pushed onto the run's call stack, supplied parameters are filled in and locked, and the left chart switches to the sub-flow's chart with a breadcrumb `Parent › Sub-flow` (clicking a parent shows its chart read-only). Reaching one of the sub-flow's End nodes returns to the parent: return values are assigned, and the run continues along the matching exit (or the follower chooses). Rules:
  - It's **one run**: My runs, resume, abandon and history cover the whole run; history shows sub-flow steps indented under the Sub-flow node.
  - **Back crosses the boundary**: Back from the sub-flow's first step leaves it (its progress is discarded) to the parent step before; Back onto a completed Sub-flow node re-enters the sub-flow at its last step. Answers are kept.
  - **Access**: anyone who can run the parent can run its sub-flows within that run, even without access to the called Way's folder.
  - **Nesting**: sub-flows can call sub-flows, up to **5** deep; the breadcrumb shows the chain.
  - Preview and Browse steps enter sub-flows the same way.
- **Export** *(Phase 2)*: completed (or in-progress) run → PDF / Markdown summary: path taken, timestamps, inputs, checklist state, outcome.

## 11. Runs & Analytics

- **Run history** (Authors with edit permission, Admins): filter by Way, version, user, status, outcome, date.
- **Analytics** *(Phase 2)* per Way/version:
  - Starts, completions, completion rate, median duration.
  - **Drop-off by step** (where in-progress/abandoned runs stopped).
  - **Common paths** (top N) and outcome distribution; overlay as heatmap on the flowchart.
- Runs are automatically marked **abandoned** after **7 days** without activity (maintenance job, every 6 hours).

## 12. Architecture

### 12.1 Stack

| Layer | Choice |
|---|---|
| Frontend | React 18 + TypeScript + Vite, React Router, TanStack Query, **React Flow (@xyflow/react)**, **ELK.js**, **TipTap**, Tailwind CSS + shadcn/ui, Zustand (editor state) |
| Backend | Node.js 22 + TypeScript, **Fastify**, Zod validation, **Prisma** ORM |
| Database | **PostgreSQL 16** (incl. full-text search) |
| Storage | Pluggable: **local disk** (default) or **S3-compatible** |
| PDF | Playwright (headless Chromium) rendering a print route *(Phase 2)* |
| Email | SMTP (Nodemailer); Mailpit in dev *(Phase 2)* |
| Testing | Vitest (unit), Playwright (e2e) |
| Deploy | No containers: single Node process serving API + SPA; `embedded-postgres` in dev, native/managed PostgreSQL in prod; `.env` config |

### 12.2 Repository layout (npm workspaces)

```
ways/
  apps/
    web/            # React SPA (editor, runner, admin)
    api/            # Fastify API
  packages/
    schema/         # Zod schemas + shared TS types (flow graph, content, API DTOs)
    engine/         # Pure TS: validation, expression parser/evaluator, templating,
                    # run step resolution, graph diff, Mermaid import/export
  scripts/          # dev-db (embedded Postgres), setup helpers
  .env.example
  SPEC.md
```

`packages/engine` is used by both client (preview, instant feedback) and server (**authoritative** — the API recomputes transitions and validates inputs; the client cannot jump to arbitrary nodes).

### 12.3 Data model (Prisma, abridged)

```
User(id, email, name, passwordHash, roles[], createdAt, disabledAt?)
UserGroup(id, name) ; UserGroupMember(groupId, userId)
Session(id=sha256(token), userId, csrf, expiresAt) ; PasswordResetToken(id=sha256(token), userId, expiresAt, usedAt?)
Folder(id, parentId?, name)
FolderPermission(folderId, principalType[user|group], principalId, level[view|edit|manage])
Way(id, folderId, title, description, ownerId, status[active|archived], createdAt)
Tag(id, name) ; WayTag(wayId, tagId)
Draft(wayId PK, graph JSONB, state[editing|in_review], lockedById?, lockExpiresAt?, updatedAt, updatedById)
Version(id, wayId, number, graph JSONB, publishedAt, publishedById, submittedById, searchVector tsvector)
Review(id, wayId, baseVersionId?, snapshot JSONB, submittedById, note, status[pending|approved|rejected|withdrawn], reviewerId?, comment?, decidedAt?)
Asset(id, wayId, key, filename, mimeType, size, uploadedById, createdAt)
Run(id, wayId, versionId, userId, status[in_progress|completed|abandoned], outcome?, currentNodeId, callStack JSONB, variables JSONB, checklist JSONB, startedAt, updatedAt, completedAt?)
RunEvent(id, runId, type[enter|back|decision|auto_decision|input|complete], nodeId, edgeId?, data JSONB, at)
Notification(id, userId, type, payload JSONB, readAt?, createdAt)
Settings(id=1, appName, logoAssetId?, accentColor, runRetentionDays?)
Comment(id, wayId, nodeId, parentId?, authorId, body, resolvedAt?, createdAt)      -- Phase 2
AuditLog(id, actorId, action, entityType, entityId, data JSONB, at)
```

**Graph JSON** (`packages/schema`):

```ts
type FlowGraph = {
  schemaVersion: 1;
  layout?: { mode: 'auto' | 'manual' }; // default auto
  nodes: FlowNode[];
  edges: FlowEdge[];
  variables: VariableDef[]; // derived index of input keys, for validation
};
type FlowNode = {
  id: string;
  type: 'start' | 'end' | 'step' | 'decision' | 'input' | 'subflow' | 'group' | 'note';
  title: string;
  position: { x: number; y: number };
  parentId?: string;          // group membership
  size?: { w: number; h: number };
  content?: ProseMirrorDoc;   // includes image/callout/checklist/input/attachment nodes
  decision?: { mode: 'manual' | 'automatic' };
  end?: { outcome: string };
  subflow?: { wayId: string; inputs: { key: string; source: 'value' | 'variable'; value: unknown }[]; outputs: { from: string; to: string }[] };
  group?: { collapsed: boolean; color?: string };
};
type FlowEdge = {
  id: string; source: string; target: string;
  label?: string; condition?: string; isDefault?: boolean;
};
```

### 12.4 API (REST, JSON, `/api/v1`)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password-reset`, `POST /auth/password-reset/confirm`, `POST /setup` |
| Users/Admin | `GET/POST /users`, `PATCH /users/:id`, `GET/POST /groups`, … |
| Folders | `GET /folders` (tree), `POST /folders`, `PATCH/DELETE /folders/:id`, `PUT /folders/:id/permissions` |
| Ways | `GET /ways?folder&tag&q`, `POST /ways`, `GET/PATCH /ways/:id`, `POST /ways/:id/archive` |
| Draft | `GET /ways/:id/draft`, `PUT /ways/:id/draft` (graph, optimistic `updatedAt`), `POST /ways/:id/draft/lock`, `POST /ways/:id/draft/heartbeat`, `DELETE /ways/:id/draft/lock`, `POST /ways/:id/draft/validate`, `POST /ways/:id/draft/restore/:version` |
| Import/Export | `POST /ways/:id/draft/import/mermaid`, `GET /ways/:id/export/mermaid`, `GET /ways/:id/export/bundle`, `POST /ways/import/bundle` |
| Review | `POST /ways/:id/reviews` (submit), `POST /reviews/:id/withdraw`, `GET /reviews?status=pending`, `GET /reviews/:id` (+ diff), `POST /reviews/:id/approve`, `POST /reviews/:id/reject` |
| Versions | `GET /ways/:id/versions`, `GET /ways/:id/versions/:n` |
| Assets | `POST /ways/:id/assets` (multipart), `GET /assets/:id` (permission-checked stream) |
| Runs | `POST /ways/:id/runs`, `GET /runs?mine=1&status`, `GET /runs/:id`, `POST /runs/:id/advance` `{edgeId?}`, `POST /runs/:id/back` `{nodeId}`, `PATCH /runs/:id/state` `{variables, checklist}`, `GET /runs/:id/export?format=pdf|md` |
| Analytics | `GET /ways/:id/analytics?version` *(Phase 2)* |
| Search | `GET /search?q` |
| Notifications | `GET /notifications`, `POST /notifications/:id/read` |
| Settings | `GET /settings/public` (name, logo, accent — unauthenticated), `GET/PATCH /settings` (Admin) |

### 12.5 Security

- Server-side authorisation on every endpoint (role + folder permission); no reliance on client checks.
- CSRF protection (double-submit token) for cookie auth; rate-limiting on auth endpoints.
- Rich content sanitised on render (ProseMirror schema whitelist; no raw HTML); embeds limited to an allowlist.
- Uploaded files: MIME sniffing, size limits, served only via the permission-checked asset endpoint with `Content-Disposition`, `X-Content-Type-Options: nosniff`; SVG served as attachment only.
- Expression evaluator is sandboxed (parser, not `eval`), with length/depth limits.

## 13. Non-functional Requirements

- Editor smooth with ≥ 300 nodes; runner initial load < 2s on a typical LAN for a 100-node Way.
- Accessibility: WCAG 2.1 AA for runner (keyboard navigation of decisions, focus management on step change, alt text required for images on submit — warning).
- Browsers: latest Chrome, Edge, Firefox, Safari.
- Backups: documented `pg_dump` + copy of the asset directory (or S3 bucket).
- i18n-ready UI strings (English only in v1).

## 14. Phasing

### Phase 1 — MVP
1. Monorepo scaffold, embedded-Postgres dev setup, lint/typecheck/test scripts.
2. Auth (email/password), setup wizard, roles (Admin/Author/Approver/Follower), user admin.
3. Folders, tags, per-folder permissions, full-text search, deep links.
4. Visual editor: all node types except Sub-flow execution (node type may exist but disabled), Groups, edge labels/conditions, auto-layout, undo/redo, autosave, validation.
5. Mermaid import/export; Ways JSON bundle import/export.
6. Content: rich text, images/paste, callouts, embeds, attachments, checklists, input fields, templating.
7. Runner: left chart (highlighting, back-nav, read-only preview), right content, manual & automatic decisions, persisted resumable runs, "My runs".
8. Draft → Review (visual graph + content diff) → Publish; reject with comments; no self-approval; restore version; archive.
9. Edit locking; in-app notifications; audit log.
10. Branding settings (name, logo, accent colour), light/dark mode; run retention setting and nightly cleanup job.

### Phase 1b — Governance & administration *(built)*
1. Admin → Folders: nested folder tree with owner, description, icon, default review interval, archive/restore, drag to move/reorder; owners/managers administer their subtree.
2. Folder permissions as View & run / Create & edit / Manage for users, groups or everyone (group membership enough to edit), additive inheritance with break.
3. Way details inline on the Authoring panel; review settings changes via settings-change review.
4. Periodic review: intervals, due dates, responsible party, Start periodic review → approver sign-off (no new version when unchanged), reminders, badges, Admin → Review schedule.

### Phase 2
Sub-flows (call/return, breadcrumb, parameter & return-value mapping) *(built)* · image annotation *(built)* · analytics (drop-off, paths, heatmap) · run export PDF/Markdown · email notifications · node comments with @mentions.

### Phase 3
OIDC SSO · real-time co-editing (Yjs) · configurable N approvers · webhooks & public API (tokens).

## 15. Phase 1 Acceptance Criteria (key scenarios)

1. Admin completes setup, creates an Author, an Approver, and a Follower.
2. Author creates a Way in folder "IT", builds Start → Input (`os` select) → automatic Decision (`os == "Windows"` / default) → two Steps with screenshots and a required checklist → End nodes "Resolved"/"Escalated", grouped in a "Diagnosis" group.
3. Validation flags a missing default edge; fixed; submit succeeds and locks the draft.
4. Author cannot approve; Approver sees the diff, rejects with a comment; Author edits and resubmits; Approver approves → v1 published.
5. Follower with view on "IT" finds the Way via search, runs it: chart highlights current/visited/path; checklist gates Next; `{{os}}` renders in content; previews an unvisited node read-only; pauses, returns later, resumes at same step; completes with outcome.
6. Author publishes v2; Follower's in-progress v1 run continues on v1; new runs use v2.
7. Follower without permission on "HR" cannot see or open HR Ways (UI and API).
8. Mermaid exported from the Way re-imports into a new draft with equivalent nodes, edges, labels, and subgraphs.
9. A second Author opening the draft sees "Being edited by X" and read-only mode.

## 16. Resolved Decisions

| Topic | Decision |
|---|---|
| Completed runs | Read-only record. **"Run again"** starts a new run on the latest published version, with an optional "prefill from previous run" (matching variable keys only). |
| Back-navigation values | Previously entered values are **kept** (prefilled when moving forward again). Automatic decisions are **re-evaluated** with current values. Run summary/export includes only values captured on nodes in the **final path**. |
| Retention | Data kept **indefinitely** by default. Admin setting: retention days for completed/abandoned runs (blank = forever); nightly job purges expired runs and their events. Assets referenced by any Version are retained (including archived Ways). Draft assets not referenced by the draft or any version are purged after **7 days**. |
| Branding | **Phase 1**: Admin sets app name, logo, and accent colour; light/dark mode follows system preference with a user toggle. Custom CSS deferred. |
| Periodic review | Every periodic review needs an **approver's sign-off**, even with no changes (sign-off creates no new version). Interval: folder default (inherited) with per-Way override; due = last approval + interval; responsible = owner, a named user, or a group. Reminders start **30 days** before due (admin setting). Overdue Ways are **not blocked** and followers aren't told. |
| Way details | Shown inline on the Authoring panel. Title/description/folder/tags/owner take effect immediately; review interval/responsible changes need approval (settings-change review). |
| Folders | Nested; owner, description, square **icon**; **archive** instead of delete (folder, subfolders and their Ways hidden; restorable). Owners and managers administer their subtree. |
| Folder permissions | Three sections — View & run / Create & edit / Manage — for users, groups or everyone; **group membership alone grants editing** (no Author role needed); additive inheritance with an opt-out. |

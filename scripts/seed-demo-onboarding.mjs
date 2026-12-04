// Seeds (or updates) the "New Starter Onboarding" demo: a parent Way that calls three sub-flows, one of
// which calls a nested sub-flow. Uses the HTTP API of a running server as an admin and publishes directly.
// Safe to re-run: folders, the group and Ways are matched by name/title and republished only when changed.
//
//   npm run seed:demo                       (dev server on http://localhost:3000)
//   WAYS_URL=https://ways.example.com SEED_EMAIL=… SEED_PASSWORD=… npm run seed:demo
// See docs/demo-onboarding.md for what the demo shows.

const BASE = `${process.env.WAYS_URL ?? 'http://localhost:3000'}/api/v1`;
const EMAIL = process.env.SEED_EMAIL ?? 'admin@example.com';
const PASSWORD = process.env.SEED_PASSWORD ?? 'password1234';
const AUTHOR_EMAIL = process.env.SEED_AUTHOR_EMAIL ?? 'author@example.com';

// ---------- HTTP ----------
const jar = {};
async function api(method, path, body, { allow = [] } = {}) {
  const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
  if (jar.ways_csrf) headers['x-csrf-token'] = decodeURIComponent(jar.ways_csrf);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  for (const c of r.headers.getSetCookie()) {
    const [kv] = c.split(';');
    const [k, ...v] = kv.split('=');
    jar[k] = v.join('=');
  }
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (r.status >= 400 && !allow.includes(r.status)) throw new Error(`${method} ${path} → ${r.status}: ${JSON.stringify(data, null, 2)}`);
  return { status: r.status, data };
}

async function uploadPng(path, buffer, filename) {
  const fd = new FormData();
  fd.append('file', new Blob([buffer], { type: 'image/png' }), filename);
  const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': decodeURIComponent(jar.ways_csrf) };
  const r = await fetch(BASE + path, { method: 'POST', headers, body: fd });
  if (!r.ok) throw new Error(`Upload failed: ${r.status} ${await r.text()}`);
  return r.json();
}

// ---------- mock screenshot ----------
/** A mock "Add a user" admin screen; element positions are fixed so annotations line up. */
const MOCK_ALT = 'Admin centre — Add a user';
const MOCK_HTML = `<!doctype html><html><body style="margin:0;width:1200px;height:720px;font-family:Segoe UI,system-ui,sans-serif;background:#f8fafc;color:#0f172a">
<div style="position:absolute;left:0;top:0;width:1200px;height:56px;background:#1e3a8a;color:#fff;display:flex;align-items:center;padding-left:24px;font-weight:600;font-size:18px">Admin centre</div>
<div style="position:absolute;left:0;top:56px;width:220px;height:664px;background:#fff;border-right:1px solid #e2e8f0;font-size:15px">
  <div style="padding:14px 24px;color:#64748b">Home</div>
  <div style="padding:14px 24px;background:#dbeafe;color:#1e3a8a;font-weight:600">Users</div>
  <div style="padding:14px 24px;color:#64748b">Groups</div>
  <div style="padding:14px 24px;color:#64748b">Licences</div>
  <div style="padding:14px 24px;color:#64748b">Settings</div>
</div>
<div style="position:absolute;left:260px;top:84px;font-size:24px;font-weight:600">Active users</div>
<div style="position:absolute;left:1000px;top:80px;width:160px;height:40px;background:#2563eb;color:#fff;border-radius:6px;display:flex;align-items:center;justify-content:center;font-weight:600">+ Add a user</div>
<div style="position:absolute;left:260px;top:150px;width:900px;height:520px;background:#fff;border:1px solid #e2e8f0;border-radius:8px"></div>
<div style="position:absolute;left:290px;top:172px;font-size:18px;font-weight:600">Set up the basics</div>
${[['First name', 'Sam', 220], ['Last name', 'Lee', 300], ['Username', 'sam.lee@example.com', 380]].map(([l, v, y]) => `<div style="position:absolute;left:290px;top:${y}px;font-size:13px;color:#475569">${l}</div><div style="position:absolute;left:290px;top:${y + 20}px;width:420px;height:36px;border:1px solid #cbd5e1;border-radius:6px;padding-left:10px;line-height:36px;font-size:15px">${v}</div>`).join('')}
<div style="position:absolute;left:760px;top:220px;font-size:13px;color:#475569">Temporary password</div>
<div style="position:absolute;left:760px;top:240px;width:360px;height:36px;border:1px solid #cbd5e1;border-radius:6px;padding-left:10px;line-height:36px;font-family:Consolas,monospace">••••••••••••</div>
<div style="position:absolute;left:290px;top:470px;font-size:13px;color:#475569">Licence</div>
<div style="position:absolute;left:290px;top:492px;display:flex;align-items:center;gap:8px;font-size:15px"><span style="width:18px;height:18px;border:2px solid #2563eb;border-radius:3px;background:#2563eb"></span> Microsoft 365 Business Standard</div>
<div style="position:absolute;left:290px;top:600px;width:150px;height:40px;background:#16a34a;color:#fff;border-radius:6px;display:flex;align-items:center;justify-content:center;font-weight:600">Finish adding</div>
</body></html>`;

async function renderMock() {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 720 } });
  await page.setContent(MOCK_HTML);
  const png = await page.screenshot({ type: 'png' });
  await browser.close();
  return png;
}

/** Reuses the mock screenshot already in the Way's draft (so re-runs don't republish), else uploads it. */
async function mockScreenshot(wayId) {
  const draft = (await api('GET', `/ways/${wayId}/draft`)).data.graph;
  let found = null;
  const walk = (n) => {
    if (n?.type === 'image' && n.attrs?.alt === MOCK_ALT) found = n.attrs;
    (n?.content ?? []).forEach(walk);
  };
  draft.nodes.forEach((n) => walk(n.content));
  if (found) return { id: found.assetId, url: found.src };
  return uploadPng(`/ways/${wayId}/assets`, await renderMock(), 'admin-add-user.png');
}

/** The mock screenshot with numbered markers, boxes, a highlight, an arrow and a text note. */
const annotatedMock = (asset) => ({
  type: 'image',
  attrs: {
    assetId: asset.id,
    src: asset.url,
    alt: MOCK_ALT,
    caption: 'Admin centre → Users → Add a user',
    annotations: {
      w: 1200,
      h: 720,
      crop: null,
      shapes: [
        { id: 'm1', type: 'marker', x: 236, y: 129, color: '#e11d48', width: 2 },
        { id: 'r1', type: 'rect', x: 994, y: 74, w: 172, h: 52, color: '#e11d48', width: 2 },
        { id: 'm2', type: 'marker', x: 980, y: 100, color: '#e11d48', width: 2 },
        { id: 'r2', type: 'rect', x: 282, y: 372, w: 440, h: 72, color: '#2563eb', width: 2 },
        { id: 'm3', type: 'marker', x: 740, y: 418, color: '#e11d48', width: 2 },
        { id: 'h1', type: 'highlight', x: 284, y: 484, w: 330, h: 32, color: '#facc15', width: 2 },
        { id: 'm4', type: 'marker', x: 630, y: 500, color: '#e11d48', width: 2 },
        { id: 'a1', type: 'arrow', x1: 560, y1: 660, x2: 448, y2: 625, color: '#16a34a', width: 2 },
        { id: 'm5', type: 'marker', x: 580, y: 668, color: '#e11d48', width: 2 },
        { id: 't1', type: 'text', x: 760, y: 312, text: 'Never share — sent by SMS', color: '#e11d48', width: 1 },
      ],
    },
  },
});
const marker = (n) => ({ type: 'markerRef', attrs: { n } });
/** Paragraph mixing text and marker badges: pass strings and numbers. */
const pm = (...parts) => ({ type: 'paragraph', content: parts.flatMap((x) => (typeof x === 'number' ? [marker(x)] : marks(x))) });
const steps = (...items) => ({ type: 'orderedList', attrs: { start: 1 }, content: items.map((i) => ({ type: 'listItem', content: [pm(...i)] })) });

// ---------- content helpers ----------
const marks = (s) =>
  s
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) => (part.startsWith('**') ? { type: 'text', text: part.slice(2, -2), marks: [{ type: 'bold' }] } : { type: 'text', text: part }));
const doc = (...c) => ({ type: 'doc', content: c });
const p = (s) => ({ type: 'paragraph', content: marks(s) });
const h = (s, level = 3) => ({ type: 'heading', attrs: { level }, content: marks(s) });
const ul = (...items) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
const ol = (...items) => ({ type: 'orderedList', attrs: { start: 1 }, content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
const callout = (variant, ...c) => ({ type: 'callout', attrs: { variant }, content: c.map((x) => (typeof x === 'string' ? p(x) : x)) });
const quote = (...lines) => ({ type: 'blockquote', content: lines.map(p) });
/** Items starting with "?" are optional. */
const checklist = (prefix, ...items) => ({
  type: 'checklist',
  attrs: { items: items.map((t, i) => ({ id: `${prefix}-${i + 1}`, text: t.replace(/^\?/, ''), required: !t.startsWith('?') })) },
});
const field = (key, label, type, extra = {}) => ({ type: 'inputField', attrs: { key, label, type, required: true, ...extra } });
const cell = (s, header = false) => ({ type: header ? 'tableHeader' : 'tableCell', content: [p(s)] });
const table = (head, ...rows) => ({
  type: 'table',
  content: [{ type: 'tableRow', content: head.map((c) => cell(c, true)) }, ...rows.map((r) => ({ type: 'tableRow', content: r.map((c) => cell(c)) }))],
});

const DEPARTMENTS = ['Sales', 'Engineering', 'Finance', 'Operations', 'People & Culture'];
const SITES = ['Head office', 'Warehouse', 'Remote'];
const COLORS = {
  green: { background: '#dcfce7', border: '#16a34a' },
  amber: { background: '#fef3c7', border: '#d97706' },
  blue: { background: '#dbeafe', border: '#2563eb' },
  violet: { background: '#ede9fe', border: '#7c3aed' },
};
const style = (color, icon) => ({ style: { ...COLORS[color], ...(icon ? { icon } : {}) } });

/** Small graph builder: nodes in flow order (auto layout positions them). */
function graph(build) {
  const nodes = [];
  const edges = [];
  let n = 0;
  const g = {
    node: (id, type, title, extra = {}) => nodes.push({ id, type, title, position: { x: 0, y: n++ * 120 }, ...extra }),
    group: (id, title, color) => g.node(id, 'group', title, { group: { collapsed: false, ...(color ? { color } : {}) } }),
    edge: (source, target, extra = {}) => edges.push({ id: `e${edges.length + 1}`, source, target, ...extra }),
  };
  build(g);
  return { schemaVersion: 1, layout: { mode: 'auto' }, nodes, edges };
}

// ---------- Ways ----------

/** Nested sub-flow: called from "Building access & induction" for warehouse starters. */
const inductionGraph = () =>
  graph(({ node, edge }) => {
    node('start', 'start', 'Warehouse safety induction', {
      content: doc(
        p('Every new starter working at the **warehouse** completes this induction before they are given building access.'),
        callout('info', 'This Way is a **building block**: it is called from “Building access & induction”, which is itself a sub-flow of “New Starter Onboarding”.'),
      ),
    });
    node('briefing', 'step', 'Site safety briefing', {
      ...style('amber', 'shield'),
      content: doc(
        p('Walk the new starter through the site. Cover each item and tick it off.'),
        checklist('brief', 'Emergency exits and assembly point shown', 'First aid kits and wardens introduced', 'Forklift traffic zones explained', 'High-visibility vest, safety boots and gloves issued', '?Locker allocated'),
        callout('warning', 'Nobody enters the racking area without completed PPE sign-off.'),
      ),
    });
    node('ack', 'input', 'PPE sign-off', {
      content: doc(field('ppe_ack', 'Confirm', 'boolean', { help: 'I confirm the new starter has received and understood their PPE' })),
    });
    node('done', 'end', 'Inducted', { end: { outcome: 'Inducted' }, ...style('green') });
    edge('start', 'briefing');
    edge('briefing', 'ack');
    edge('ack', 'done');
  });

const accountsGraph = (screenshot) =>
  graph(({ node, edge }) => {
    node('start', 'start', 'Create system accounts', {
      content: doc(
        p('Create the accounts a new starter needs before their first day.'),
        callout('tip', 'When this Way is run from “New Starter Onboarding”, the name, department and start date are **supplied by the onboarding** and shown locked — no need to re-type them.'),
      ),
    });
    node('details', 'input', 'Confirm the new starter', {
      content: doc(
        field('employee_name', 'Full name', 'text'),
        field('department', 'Department', 'select', { options: DEPARTMENTS }),
        field('start_date', 'Start date', 'date'),
        field('username', 'Preferred username', 'text', { required: false, help: 'Leave blank to use firstname.lastname' }),
      ),
    });
    node('core', 'step', 'Create core accounts', {
      ...style('blue', 'user-plus'),
      content: doc(
        p('Create the directory account in the **Admin centre**:'),
        steps(['Open ', 1, ' **Users**'], ['Select ', 2, ' **+ Add a user**'], ['Check the username ', 3, ' — it’s firstname.lastname unless a preferred one was given'], ['Make sure ', 4, ' **Microsoft 365 Business Standard** is ticked'], ['Select ', 5, ' **Finish adding**']),
        annotatedMock(screenshot),
        callout('tip', 'Hover a numbered badge to highlight it on the screenshot. Click the screenshot to zoom.'),
        checklist('core', 'Directory (Entra ID) account created for {{employee_name}}', 'Microsoft 365 licence assigned', 'Added to the {{department}} distribution list', 'MFA enrolment invitation sent', '?Shared mailbox access requested'),
      ),
    });
    node('route', 'decision', 'Department-specific systems?', { decision: { mode: 'automatic' } });
    node('eng', 'step', 'Engineering tools', { content: doc(checklist('eng', 'GitHub organisation invite sent', 'Jira and Confluence access granted', 'VPN profile issued')) });
    node('fin', 'step', 'Finance systems', { content: doc(checklist('fin', 'Xero user created (read-only until training)', 'Expense approval role set'), callout('warning', 'Finance access needs the Finance Manager’s written approval — attach it to the ticket.')) });
    node('sales', 'step', 'Sales tools', { content: doc(checklist('sales', 'CRM licence assigned', 'Phone system extension created')) });
    node('done', 'end', 'Accounts created', { end: { outcome: 'Accounts created' }, ...style('green') });
    edge('start', 'details');
    edge('details', 'core');
    edge('core', 'route');
    edge('route', 'eng', { label: 'Engineering', condition: 'department == "Engineering"' });
    edge('route', 'fin', { label: 'Finance', condition: 'department == "Finance"' });
    edge('route', 'sales', { label: 'Sales', condition: 'department == "Sales"' });
    edge('route', 'done', { label: 'Other', isDefault: true });
    edge('eng', 'done');
    edge('fin', 'done');
    edge('sales', 'done');
  });

const equipmentGraph = () =>
  graph(({ node, group, edge }) => {
    node('start', 'start', 'Set up IT equipment', {
      content: doc(p('Prepare the device and peripherals for a new starter.'), callout('info', 'Ends with **Equipment ready** or **Equipment on order** — the calling Way can branch on which.')),
    });
    node('choose', 'input', 'Choose the equipment', {
      content: doc(
        field('device', 'Device', 'select', { options: ['Laptop', 'Desktop'] }),
        field('os', 'Operating system', 'select', { options: ['Windows', 'Mac'] }),
        field('needs_monitor', 'External monitor', 'boolean', { required: false, help: 'Needs an external monitor and dock' }),
      ),
    });
    node('stock', 'decision', 'Is the device in stock?', { decision: { mode: 'manual' }, content: doc(p('Check the IT store for a {{os}} {{device}}.')) });
    node('order', 'step', 'Order the device', {
      ...style('amber', 'truck'),
      content: doc(checklist('order', 'Purchase request raised', 'Expected delivery date noted on the ticket'), field('order_eta', 'Expected delivery', 'date', { required: false })),
    });
    node('onorder', 'end', 'Equipment on order', { end: { outcome: 'Equipment on order' }, ...style('amber') });
    group('g-build', 'Build the device', '#6366f1');
    node('build', 'decision', 'Which build?', { decision: { mode: 'automatic' }, parentId: 'g-build' });
    node('mac', 'step', 'Enrol the Mac', { parentId: 'g-build', content: doc(ol('Sign in to **Jamf** and assign the Mac to the new starter', 'Apply the standard configuration profile', 'Run software updates')) });
    node('win', 'step', 'Image with Autopilot', { parentId: 'g-build', content: doc(ol('Register the hardware hash in **Intune**', 'Assign the Autopilot profile', 'Run the out-of-box setup to confirm enrolment')) });
    node('monitor', 'decision', 'Monitor needed?', { decision: { mode: 'automatic' } });
    node('dock', 'step', 'Add a monitor and dock', { content: doc(checklist('dock', 'Monitor and dock allocated', 'Cables tested')) });
    node('handover', 'step', 'Hand over the equipment', {
      ...style('blue', 'laptop'),
      content: doc(checklist('hand', 'Asset tag recorded against the new starter', 'Device signed out in the asset register', '?Charger and bag included')),
    });
    node('ready', 'end', 'Equipment ready', { end: { outcome: 'Equipment ready' }, ...style('green') });
    edge('start', 'choose');
    edge('choose', 'stock');
    edge('stock', 'build', { label: 'In stock' });
    edge('stock', 'order', { label: 'Needs ordering' });
    edge('order', 'onorder');
    edge('build', 'mac', { label: 'Mac', condition: 'os == "Mac"' });
    edge('build', 'win', { label: 'Windows', isDefault: true });
    edge('mac', 'monitor');
    edge('win', 'monitor');
    edge('monitor', 'dock', { label: 'Yes', condition: 'needs_monitor == true' });
    edge('monitor', 'handover', { label: 'No', isDefault: true });
    edge('dock', 'handover');
    edge('handover', 'ready');
  });

const accessGraph = (inductionId) =>
  graph(({ node, edge }) => {
    node('start', 'start', 'Building access & induction', { content: doc(p('Arrange building access for a new starter. Warehouse starters complete a safety induction first.')) });
    node('where', 'input', 'Where will they work?', { content: doc(field('site', 'Work location', 'select', { options: SITES })) });
    node('route', 'decision', 'Access needed?', { decision: { mode: 'automatic' } });
    node('safety', 'subflow', 'Warehouse safety induction', { subflow: { wayId: inductionId, inputs: [], outputs: [{ from: 'outcome', to: 'induction' }] }, ...style('violet') });
    node('card', 'step', 'Issue an access card', {
      ...style('blue', 'key'),
      content: doc(checklist('card', 'Photo taken for the card', 'Card programmed for {{site}}', 'Card handed over and signed for')),
    });
    node('granted', 'end', 'Access granted', { end: { outcome: 'Access granted' }, ...style('green') });
    node('remote', 'end', 'No access needed', { end: { outcome: 'No access needed' }, content: doc(p('Remote starters don’t need a building access card.')) });
    edge('start', 'where');
    edge('where', 'route');
    edge('route', 'remote', { label: 'Remote', condition: 'site == "Remote"' });
    edge('route', 'safety', { label: 'Warehouse', condition: 'site == "Warehouse"' });
    edge('route', 'card', { label: 'Head office', isDefault: true });
    edge('safety', 'card');
    edge('card', 'granted');
  });

const onboardingGraph = ({ accountsId, equipmentId, accessId }) =>
  graph(({ node, group, edge }) => {
    node('start', 'start', 'New starter onboarding', {
      content: doc(
        p('Use this Way to get a new starter ready for their first day: accounts, equipment, building access and a great first day.'),
        h('What happens'),
        ol('Record the new starter’s details', 'Send the welcome email', 'Create their system accounts', 'Set up their IT equipment (employees only)', 'Arrange building access — warehouse starters also complete a safety induction', 'Plan the first day'),
        callout('tip', 'Steps with a **link icon** run another Way — a **sub-flow**. The chart switches to it and a breadcrumb shows where you are; when it finishes you come straight back here.'),
      ),
    });
    node('details', 'input', 'New starter details', {
      content: doc(
        field('employee_name', 'Full name', 'text'),
        field('role_title', 'Role', 'text'),
        field('department', 'Department', 'select', { options: DEPARTMENTS }),
        field('employment', 'Employment type', 'select', { options: ['Employee', 'Contractor'] }),
        field('start_date', 'Start date', 'date'),
        field('site', 'Work location', 'select', { options: SITES }),
        field('manager', 'Manager', 'text'),
      ),
    });
    node('welcome', 'step', 'Send the welcome email', {
      ...style('blue', 'mail'),
      content: doc(
        p('Copy this into a new email to the new starter’s personal address:'),
        quote('Hi {{employee_name}},', 'Welcome to the {{department}} team! We’re looking forward to you starting as {{role_title}} on {{start_date}}.', 'You’ll be based at our {{site}} location and {{manager}} will meet you on your first morning.'),
        checklist('welcome', 'Welcome email sent', '?Calendar invite for the first morning sent'),
      ),
    });
    node('accounts', 'subflow', 'Create system accounts', {
      ...style('violet'),
      subflow: {
        wayId: accountsId,
        inputs: [
          { key: 'employee_name', source: 'variable', value: 'employee_name' },
          { key: 'department', source: 'variable', value: 'department' },
          { key: 'start_date', source: 'variable', value: 'start_date' },
        ],
        outputs: [
          { from: 'outcome', to: 'accounts_status' },
          { from: 'username', to: 'username' },
        ],
      },
    });
    node('kind', 'decision', 'Employee or contractor?', { decision: { mode: 'automatic' } });
    node('equipment', 'subflow', 'Set up IT equipment', {
      ...style('violet'),
      subflow: {
        wayId: equipmentId,
        // Policy: every employee gets a monitor and dock.
        inputs: [{ key: 'needs_monitor', source: 'value', value: true }],
        outputs: [
          { from: 'outcome', to: 'equipment_status' },
          { from: 'device', to: 'device' },
        ],
      },
    });
    node('loan', 'step', 'Arrange a loan device', {
      ...style('amber', 'laptop'),
      content: doc(callout('warning', 'The new {{device}} won’t arrive before day one — lend a device from the loan pool so {{employee_name}} can work.'), checklist('loan', 'Loan device signed out', 'Reminder set to swap it when the new device arrives')),
    });
    node('access', 'subflow', 'Building access & induction', {
      ...style('violet'),
      subflow: { wayId: accessId, inputs: [{ key: 'site', source: 'variable', value: 'site' }], outputs: [{ from: 'outcome', to: 'access_status' }] },
    });
    group('g-day1', 'First day', '#10b981');
    node('buddy', 'input', 'Assign a buddy', {
      parentId: 'g-day1',
      content: doc(p('A buddy from the {{department}} team helps {{employee_name}} settle in during their first weeks.'), field('buddy_name', 'Buddy', 'text')),
    });
    node('day1', 'step', 'First-day plan', {
      parentId: 'g-day1',
      ...style('green', 'calendar'),
      content: doc(
        checklist('day1', '{{manager}} will meet {{employee_name}} at 9:00', 'Desk or workspace ready', 'Lunch with {{buddy_name}} booked', '?Team announcement posted'),
        callout('info', 'Remind {{manager}} to book the 30-day check-in.'),
      ),
    });
    node('summary', 'step', 'Onboarding summary', {
      content: doc(
        p('Here’s what was arranged for **{{employee_name}}**:'),
        table(['Item', 'Status'], ['Role', '{{role_title}}, {{department}}'], ['Start date', '{{start_date}} at {{site}}'], ['Accounts', '{{accounts_status}}'], ['Building access', '{{access_status}}'], ['Buddy', '{{buddy_name}}']),
      ),
    });
    node('done', 'end', 'Onboarding complete', { end: { outcome: 'Onboarded' }, ...style('green') });
    edge('start', 'details');
    edge('details', 'welcome');
    edge('welcome', 'accounts');
    edge('accounts', 'kind');
    edge('kind', 'access', { label: 'Contractor', condition: 'employment == "Contractor"' });
    edge('kind', 'equipment', { label: 'Employee', isDefault: true });
    edge('equipment', 'access', { label: 'Equipment ready' });
    edge('equipment', 'loan', { label: 'Equipment on order' });
    edge('loan', 'access');
    edge('access', 'buddy');
    edge('buddy', 'day1');
    edge('day1', 'summary');
    edge('summary', 'done');
  });

// ---------- upserts ----------
async function ensureFolder(name, parentId, description) {
  const folders = (await api('GET', '/folders?includeArchived=1')).data;
  const found = folders.find((f) => f.name === name && (f.parentId ?? null) === (parentId ?? null));
  if (found) return found.id;
  return (await api('POST', '/folders', { name, parentId, description })).data.id;
}

async function ensureGroup(name, memberIds) {
  const groups = (await api('GET', '/groups')).data;
  const found = groups.find((g) => g.name === name);
  if (found) return found.id;
  return (await api('POST', '/groups', { name, memberIds })).data.id;
}

async function upsertWay({ folderId, title, description, tags, graph: g, ownerId, allowResume = false }) {
  const existing = (await api('GET', `/ways?folderId=${folderId}&includeArchived=1`)).data.find((w) => w.title === title);
  const id = existing?.id ?? (await api('POST', '/ways', { folderId, title, description, tags })).data.id;
  await api('PATCH', `/ways/${id}`, { description, tags, layoutMode: 'auto', allowResume, ...(ownerId ? { ownerId } : {}) });
  const lock = await api('POST', `/ways/${id}/draft/lock`, undefined, { allow: [409] });
  if (lock.status === 409) {
    await api('DELETE', `/ways/${id}/draft/lock?force=1`);
    await api('POST', `/ways/${id}/draft/lock`);
  }
  await api('PUT', `/ways/${id}/draft`, { graph: typeof g === 'function' ? await g(id) : g });
  const issues = (await api('POST', `/ways/${id}/draft/validate`)).data;
  for (const i of issues) console.log(`  ${i.level}: ${title} — ${i.message}`);
  const r = await api('POST', `/ways/${id}/reviews`, { note: 'Demo content (scripts/seed-demo-onboarding.mjs)', direct: true }, { allow: [400] });
  await api('DELETE', `/ways/${id}/draft/lock`);
  if (r.status === 400 && !/no changes/i.test(JSON.stringify(r.data))) throw new Error(`Publishing ${title} failed: ${JSON.stringify(r.data)}`);
  const way = (await api('GET', `/ways/${id}`)).data;
  console.log(`${r.status === 200 ? 'published' : 'unchanged'}  ${title} (v${way.latestVersion})  /ways/${way.path}`);
  return id;
}

// ---------- run ----------
await api('POST', '/auth/login', { email: EMAIL, password: PASSWORD });
const users = (await api('GET', '/users')).data;
const author = users.find((u) => u.email === AUTHOR_EMAIL);

const people = await ensureFolder('People & Culture', null, 'Processes for hiring, onboarding and supporting our people.');
const onboarding = await ensureFolder('Onboarding', people, 'Getting new starters ready for day one.');
const blocks = await ensureFolder('Onboarding building blocks', people, 'Reusable steps called as sub-flows from onboarding Ways. Hidden from followers — they run these through the parent Way.');
// Building blocks: only the onboarding team (and admins) can see or edit them; followers reach them only via a sub-flow.
const team = await ensureGroup('Onboarding team', author ? [author.id] : []);
await api('PUT', `/folders/${blocks}/permissions`, { inheritPermissions: false, permissions: [{ principalType: 'group', principalId: team, level: 'edit' }] });
await api('PUT', `/folders/${onboarding}/permissions`, { inheritPermissions: true, permissions: [{ principalType: 'group', principalId: team, level: 'edit' }] });

const owner = author?.id;
const inductionId = await upsertWay({ folderId: blocks, title: 'Warehouse safety induction', description: 'Site safety briefing and PPE sign-off for warehouse starters.', tags: ['onboarding', 'safety', 'building block'], graph: inductionGraph(), ownerId: owner });
const accountsId = await upsertWay({ folderId: blocks, title: 'Create system accounts', description: 'Directory, email and department-specific system accounts.', tags: ['onboarding', 'it', 'building block'], graph: async (id) => accountsGraph(await mockScreenshot(id)), ownerId: owner });
const equipmentId = await upsertWay({ folderId: blocks, title: 'Set up IT equipment', description: 'Choose, build and hand over a device; order it if out of stock.', tags: ['onboarding', 'it', 'building block'], graph: equipmentGraph(), ownerId: owner });
const accessId = await upsertWay({ folderId: blocks, title: 'Building access & induction', description: 'Access cards, with a nested safety induction for warehouse starters.', tags: ['onboarding', 'facilities', 'building block'], graph: accessGraph(inductionId), ownerId: owner });
await upsertWay({
  folderId: onboarding,
  title: 'New Starter Onboarding',
  description: 'Everything needed to get a new starter ready for day one — accounts, equipment, access and their first day.',
  tags: ['onboarding', 'new starter', 'demo'],
  graph: onboardingGraph({ accountsId, equipmentId, accessId }),
  ownerId: owner,
  allowResume: true,
});
// A 12-month periodic review on the parent (applied directly as admin; ignored if already set).
const parent = (await api('GET', `/ways?folderId=${onboarding}`)).data.find((w) => w.title === 'New Starter Onboarding');
await api('POST', `/ways/${parent.id}/review-settings`, { reviewIntervalMonths: 12, reviewResponsibleType: 'owner', direct: true }, { allow: [400, 409] });
console.log('done');

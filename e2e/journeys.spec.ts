import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * Phase 1 acceptance journeys through the real UI, against a production-mode server.
 * Each step uses its own browser context (one per user) and builds on the previous step.
 */

const PASSWORD = 'password1234';
const USERS = {
  admin: { name: 'Ada Admin', email: 'admin@e2e.local' },
  author: { name: 'Arthur Author', email: 'author@e2e.local' },
  approver: { name: 'Pat Approver', email: 'approver@e2e.local' },
  follower: { name: 'Fran Follower', email: 'follower@e2e.local' },
};
const WAY = 'Set up a new starter';
const FLOW = `flowchart TD
  A([Start]) --> B{Laptop or desktop?}
  B -->|Laptop| C[Set up the laptop]
  B -->|Desktop| D[Set up the desktop]
  C --> E([Done])
  D --> E`;

async function signIn(browser: Browser, who: keyof typeof USERS): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'All Ways' })).toBeVisible();
  return page;
}

/** The runner chart shows the step with this title centred at the focus zoom (1.25x). */
async function expectCentred(page: Page, title: string) {
  const node = page.locator('.react-flow__node').filter({ hasText: title });
  await expect
    .poll(async () => {
      const [pane, box] = await Promise.all([page.locator('.react-flow').boundingBox(), node.boundingBox()]);
      const scale = await page.locator('.react-flow__viewport').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
      if (!pane || !box) return null;
      const dx = box.x + box.width / 2 - (pane.x + pane.width / 2);
      const dy = box.y + box.height / 2 - (pane.y + pane.height / 2);
      return { centred: Math.abs(dx) <= 2 && Math.abs(dy) <= 2, scale: Math.round(scale * 100) / 100 };
    })
    .toEqual({ centred: true, scale: 1.25 });
}

test.describe.serial('Phase 1 journeys', () => {
  test('first-run setup creates the administrator', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /set up Ways/i })).toBeVisible();
    await page.getByLabel('Your name').fill(USERS.admin.name);
    await page.getByLabel('Email').fill(USERS.admin.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: /Create admin/ }).click();
    await expect(page.getByRole('heading', { name: 'All Ways' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Admin', exact: true }).first()).toBeVisible();
  });

  test('admin creates users and a restricted folder', async ({ browser }) => {
    const page = await signIn(browser, 'admin');
    await page.getByRole('link', { name: 'Admin', exact: true }).first().click();
    for (const [who, role] of [
      ['author', 'author'],
      ['approver', 'approver'],
      ['follower', 'follower'],
    ] as const) {
      await page.getByRole('button', { name: 'Add user' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name').fill(USERS[who].name);
      await dialog.getByLabel('Email').fill(USERS[who].email);
      await dialog.getByLabel('Initial password').fill(PASSWORD);
      // Followers are ticked by default; set exactly the wanted role.
      for (const r of ['admin', 'author', 'approver', 'follower']) {
        const box = dialog.getByRole('checkbox', { name: new RegExp(`^${r}`, 'i') });
        if ((await box.isChecked()) !== (r === role)) await box.click();
      }
      await dialog.getByRole('button', { name: 'Create user' }).click();
      await expect(page.getByRole('cell', { name: USERS[who].email })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Folders' }).click();
    for (const name of ['IT', 'HR']) {
      await page.getByRole('button', { name: 'New folder' }).click();
      await page.getByRole('dialog').getByLabel('Name').fill(name);
      await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
      await expect(page.getByTestId(`folder-row-${name}`)).toBeVisible();
    }
    // Restrict HR to admins only.
    await page.getByTestId('folder-row-HR').hover();
    await page.getByRole('button', { name: 'Settings for HR' }).click();
    await page.getByRole('dialog').getByRole('checkbox', { name: /Inherit from the parent folder/ }).uncheck();
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('admin organises folders: nests by dragging, sets an icon, and lets everyone create Ways', async ({ browser }) => {
    const page = await signIn(browser, 'admin');
    await page.goto('/admin/folders');
    await page.getByRole('button', { name: 'New folder' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill('Projects');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    const projects = page.getByTestId('folder-row-Projects');
    await expect(projects).toBeVisible();

    // Drag Projects onto the middle of IT to nest it there.
    await projects.dragTo(page.getByTestId('folder-row-IT'));
    await expect(page.getByText('Folder moved')).toBeVisible();
    const itBox = (await page.getByTestId('folder-row-IT').boundingBox())!;
    const projBox = (await projects.boundingBox())!;
    expect(projBox.y).toBeGreaterThan(itBox.y);
    expect(projBox.x + 1).toBeGreaterThanOrEqual(itBox.x);
    const padding = async (l: typeof projects) => parseFloat(await l.evaluate((el) => getComputedStyle(el).paddingLeft));
    expect(await padding(projects)).toBeGreaterThan(await padding(page.getByTestId('folder-row-IT')));

    // Icon and "Create & edit" for everyone.
    await projects.hover();
    await page.getByRole('button', { name: 'Settings for Projects' }).click();
    const dialog = page.getByRole('dialog');
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005ff02fe5b3e95e60000000049454e44ae426082', 'hex');
    await dialog.getByLabel('Icon file').setInputFiles({ name: 'projects.png', mimeType: 'image/png', buffer: png });
    await expect(dialog.getByRole('button', { name: 'Remove icon' })).toBeVisible();
    await dialog.getByLabel('Add to Create & edit').selectOption({ label: 'Everyone' });
    await expect(dialog.getByRole('button', { name: 'Remove Everyone from Create & edit' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(projects.locator('img')).toBeVisible();

    // A follower (no Author role) can now create a Way in Projects.
    const follower = await signIn(browser, 'follower');
    await follower.getByRole('link', { name: 'IT', exact: true }).click();
    await follower.getByRole('link', { name: 'Projects' }).click();
    await follower.getByRole('button', { name: 'New Way' }).click();
    await follower.getByRole('dialog').getByLabel('Title').fill('Kick-off checklist');
    await follower.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect(follower).toHaveURL(/\/w\/.+\/edit/);
  });

  test('author builds a Way from Mermaid, adds content and submits it', async ({ browser }) => {
    const page = await signIn(browser, 'author');
    await page.getByRole('link', { name: 'IT' }).click();
    await page.getByRole('button', { name: 'New Way' }).click();
    await page.getByRole('dialog').getByLabel('Title').fill(WAY);
    await page.getByRole('dialog').getByLabel('Tags').fill('onboarding');
    await page.getByRole('button', { name: 'Create & open editor' }).click();
    await expect(page.getByText('All changes saved')).toBeVisible();

    await page.getByRole('button', { name: 'Mermaid' }).click();
    await page.getByRole('dialog').getByPlaceholder(/flowchart TD/).fill(FLOW);
    page.once('dialog', (d) => d.accept());
    await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
    await expect(page.locator('.react-flow__node[data-id="C"]')).toBeVisible();

    // Content with a template variable and a required checklist.
    await page.locator('.react-flow__node[data-id="C"]').click();
    const editor = page.locator('aside .ProseMirror');
    await editor.click();
    await editor.pressSequentially('Hi {{user.name}}, charge your laptop first.');
    await page.getByRole('button', { name: 'Checklist' }).click();
    await page.getByPlaceholder('Item text').fill('Laptop is charged');

    // Styling tab.
    await page.getByRole('tab', { name: 'Style' }).click();
    await page.getByRole('button', { name: 'Green (soft)' }).click();
    await page.getByRole('tab', { name: 'Properties' }).click();

    await expect(page.getByRole('button', { name: '0 errors · 0 warnings' })).toBeVisible();
    await expect(page.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByRole('dialog').getByPlaceholder(/What changed/).fill('First version');
    await page.getByRole('dialog').getByRole('button', { name: 'Submit' }).click();
    await expect(page.getByText('In review').first()).toBeVisible();
  });

  test('approver reviews the diff and publishes', async ({ browser }) => {
    const page = await signIn(browser, 'approver');
    await page.getByRole('link', { name: /Reviews/ }).click();
    await page.getByRole('link', { name: new RegExp(WAY) }).click();
    await expect(page.getByText('First version').first()).toBeVisible();
    await expect(page.getByText(/\+\d+ added/)).toBeVisible();
    await page.getByRole('button', { name: 'Approve & publish' }).click();
    await expect(page.getByText('Published as v1')).toBeVisible();
  });

  test('author sets a periodic review interval, approves it, then completes a periodic review sign-off', async ({ browser }) => {
    const author = await signIn(browser, 'author');
    await author.getByRole('link', { name: new RegExp(WAY) }).click();
    await author.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await author.getByRole('button', { name: 'Copy link' }).click();
    await expect(author.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await author.evaluate(() => navigator.clipboard.readText())).toMatch(/\/ways\/it\/set-up-a-new-starter$/);
    await author.getByRole('button', { name: 'More copy options' }).click();
    await author.getByRole('menuitem', { name: /Link to run/ }).click();
    await expect(author.getByRole('button', { name: 'Run link copied' })).toBeVisible();
    expect(await author.evaluate(() => navigator.clipboard.readText())).toMatch(/\/ways\/it\/set-up-a-new-starter\/run$/);
    await author.getByLabel('Review interval').selectOption({ label: 'Every 1 year' });
    await author.getByRole('button', { name: 'Request change' }).click();
    await expect(author.getByText('A change to these settings is awaiting approval')).toBeVisible();

    const approver = await signIn(browser, 'approver');
    await approver.getByRole('link', { name: /Reviews/ }).click();
    await approver.getByRole('link', { name: new RegExp(`${WAY}.*Review settings`) }).click();
    await expect(approver.getByRole('cell', { name: 'Every 1 year' })).toBeVisible();
    await approver.getByRole('button', { name: 'Approve change' }).click();
    await expect(approver.getByText('Review settings updated')).toBeVisible();

    await author.reload();
    await expect(author.getByText(/Every 1 year · last approved .* · next due/)).toBeVisible();
    await expect(author.getByText('Reviewed', { exact: true }).first()).toBeVisible();

    // Periodic review with no changes: the author starts it, an approver signs it off (no new version).
    await author.getByRole('button', { name: 'Start periodic review' }).click();
    await author.getByRole('dialog').getByLabel('Note for the approver').fill('Still accurate');
    await author.getByRole('dialog').getByRole('button', { name: 'Send to approvers' }).click();
    await expect(author.getByText('Periodic review sent to approvers')).toBeVisible();

    await approver.goto('/reviews');
    await approver.getByRole('link', { name: new RegExp(`${WAY}.*Periodic review of v1`) }).click();
    await expect(approver.getByText('No changes since v1')).toBeVisible();
    await approver.getByRole('button', { name: 'Sign off' }).click();
    await expect(approver.getByText('Signed off — next review scheduled')).toBeVisible();

    await author.reload();
    await expect(author.getByRole('button', { name: 'Start periodic review' })).toBeVisible();
    await expect(author.getByRole('tab', { name: 'Versions (1)' })).toBeVisible();
  });

  test('follower finds, runs, resumes and completes the Way', async ({ browser }) => {
    const page = await signIn(browser, 'follower');
    // Restricted folder is invisible; IT is visible.
    await expect(page.getByRole('link', { name: 'HR' })).toHaveCount(0);
    await page.getByLabel('Search').fill('charge your laptop');
    await page.getByRole('link', { name: new RegExp(WAY) }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();

    const content = page.locator('section');
    await content.getByRole('button', { name: 'Start' }).click();
    await expect(content.getByRole('heading', { name: 'Laptop or desktop?' })).toBeVisible();
    await content.getByRole('button', { name: 'Laptop' }).click();
    await expect(content.getByRole('heading', { name: 'Set up the laptop' })).toBeVisible();
    // The chart zooms to and centres the new current step.
    await expectCentred(page, 'Set up the laptop');
    await expect(content.getByText(`Hi ${USERS.follower.name}, charge your laptop first.`)).toBeVisible();

    // The required checklist blocks progress.
    await content.getByRole('button', { name: 'Next' }).click();
    await expect(content.getByText('Tick "Laptop is charged"')).toBeVisible();
    await content.getByRole('checkbox', { name: /Laptop is charged/ }).check();
    // Resume after a reload keeps the step and the ticked item.
    await page.waitForTimeout(300);
    await page.reload();
    await expect(content.getByRole('heading', { name: 'Set up the laptop' })).toBeVisible();
    await expect(content.getByRole('checkbox', { name: /Laptop is charged/ })).toBeChecked();

    await content.getByRole('button', { name: 'Next' }).click();
    await expect(content.getByText('Complete')).toBeVisible();
    await expect(content.getByRole('listitem').filter({ hasText: 'Set up the laptop' })).toBeVisible();

    await page.getByRole('link', { name: 'My runs' }).click();
    await page.getByRole('tab', { name: 'Finished' }).click();
    await expect(page.getByText(WAY)).toBeVisible();
  });

  test('a readable deep link signs the follower in and starts a new run of the Way', async ({ browser }) => {
    const finder = await signIn(browser, 'follower');
    await finder.getByRole('link', { name: 'IT', exact: true }).click();
    await expect(finder).toHaveURL(/\/ways\/it$/);
    await finder.getByRole('link', { name: new RegExp(WAY) }).click();
    await expect(finder).toHaveURL(/\/ways\/it\/set-up-a-new-starter$/);
    await expect(finder.getByRole('heading', { name: WAY })).toBeVisible();

    const page = await (await browser.newContext()).newPage();
    await page.goto('/ways/IT/Set-Up-A-New-Starter/run?device=Laptop');
    await page.getByLabel('Email').fill(USERS.follower.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/runs\/[^/]+$/);
    await expect(page.locator('section').getByRole('button', { name: 'Start' })).toBeVisible();
  });
  test('an author reuses a Way as a sub-flow; the follower runs through it and back', async ({ browser }) => {
    const author = await signIn(browser, 'author');
    await author.getByRole('link', { name: 'IT', exact: true }).click();
    await author.getByRole('button', { name: 'New Way' }).click();
    await author.getByRole('dialog').getByLabel('Title').fill('Onboard a contractor');
    await author.getByRole('button', { name: 'Create & open editor' }).click();
    await expect(author.getByText('All changes saved')).toBeVisible();
    await author.getByRole('button', { name: 'Mermaid' }).click();
    await author.getByRole('dialog').getByPlaceholder(/flowchart TD/).fill('flowchart TD\n  A([Start]) --> B[[Equipment]]\n  B --> C([Contractor ready])');
    author.once('dialog', (d) => d.accept());
    await author.getByRole('dialog').getByRole('button', { name: 'Import' }).click();

    // Choose the Way to call (the step keeps the author's own title).
    await author.locator('.react-flow__node[data-id="B"]').click();
    await author.getByLabel('Search Ways to call').fill('new starter');
    await author.getByRole('button', { name: new RegExp(WAY) }).click();
    await expect(author.locator('aside').getByText(WAY, { exact: true })).toBeVisible();
    await expect(author.getByRole('link', { name: 'Open' })).toBeVisible();
    await expect(author.getByRole('button', { name: '0 errors · 0 warnings' })).toBeVisible();
    await expect(author.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
    await author.getByRole('button', { name: 'Submit for review' }).click();
    await author.getByRole('dialog').getByRole('button', { name: 'Submit' }).click();
    await expect(author.getByText('In review').first()).toBeVisible();

    const approver = await signIn(browser, 'approver');
    await approver.goto('/reviews');
    await approver.getByRole('link', { name: /Onboard a contractor/ }).click();
    await approver.getByRole('button', { name: 'Approve & publish' }).click();
    await expect(approver.getByText('Published as v1')).toBeVisible();

    const page = await signIn(browser, 'follower');
    await page.getByLabel('Search').fill('Onboard a contractor');
    await page.getByRole('link', { name: /Onboard a contractor/ }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    const content = page.locator('section');
    await content.getByRole('button', { name: 'Start' }).click();
    // Inside the sub-flow: breadcrumb and the called Way's chart and steps.
    const crumbs = page.getByRole('navigation', { name: 'Sub-flow' });
    await expect(crumbs.getByRole('button', { name: 'Onboard a contractor' })).toBeVisible();
    await expect(crumbs.getByRole('button', { name: WAY })).toBeVisible();
    await content.getByRole('button', { name: 'Start' }).click();
    await content.getByRole('button', { name: 'Desktop' }).click();
    await expect(content.getByRole('heading', { name: 'Set up the desktop' })).toBeVisible();
    // Back out to the first sub-flow step and forward again.
    await content.getByRole('button', { name: 'Back' }).click();
    await content.getByRole('button', { name: 'Desktop' }).click();
    await content.getByRole('button', { name: 'Next' }).click();
    // Returned to the parent and finished.
    await expect(content.getByText('Complete')).toBeVisible();
    await expect(crumbs).toHaveCount(0);
    await expect(content.getByRole('listitem').filter({ hasText: 'Set up the desktop' })).toBeVisible();
  });
  test('an author annotates a screenshot; markers link text and image in the preview', async ({ browser }) => {
    const author = await signIn(browser, 'author');
    const shot = await author.screenshot({ clip: { x: 0, y: 0, width: 900, height: 500 } });
    await author.getByRole('link', { name: new RegExp(WAY) }).first().click();
    await author.getByRole('button', { name: 'Edit flow' }).click();
    await author.locator('.react-flow__node[data-id="D"]').click();
    await author.locator('aside .ProseMirror').click();
    await author.keyboard.type('Click ');
    await author.locator('aside input[type=file]').setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: shot });
    await expect(author.locator('aside figure img')).toBeVisible();
    const draft = () => author.evaluate((id) => fetch(`/api/v1/ways/${id}/draft`).then((r) => r.json()), author.url().split('/w/')[1].split('/')[0]);
    const imageOf = (g: any) => {
      const step = g.graph.nodes.find((n: any) => n.id === 'D');
      return step.content.content.find((c: any) => c.type === 'image').attrs;
    };
    await expect(author.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
    const original = imageOf(await draft()).assetId;

    await author.getByRole('button', { name: 'Annotate' }).click();
    const dialog = author.getByRole('dialog', { name: 'Annotate image' });
    const canvas = dialog.getByTestId('annotation-canvas');
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;
    const drag = async (x1: number, y1: number, x2: number, y2: number) => {
      await author.mouse.move(box.x + x1, box.y + y1);
      await author.mouse.down();
      await author.mouse.move(box.x + x2, box.y + y2, { steps: 5 });
      await author.mouse.up();
    };
    await author.keyboard.press('r');
    await drag(40, 40, 200, 140);
    await author.keyboard.press('n');
    await author.mouse.click(box.x + 260, box.y + 80);
    await author.keyboard.press('x');
    await drag(300, 150, 420, 200);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(author.getByRole('button', { name: 'Edit annotations' })).toBeVisible();

    // Reference marker 1 from the text.
    await author.locator('aside .ProseMirror p', { hasText: 'Click' }).click();
    await author.keyboard.press('End');
    await author.getByRole('button', { name: 'Reference a numbered marker' }).click();
    await author.getByRole('button', { name: 'Insert marker 1' }).click();
    await expect(author.getByText('All changes saved')).toBeVisible({ timeout: 15_000 });
    const saved = imageOf(await draft());
    expect(saved.annotations.shapes.map((s: any) => s.type)).toEqual(['rect', 'marker']);
    // The redaction was baked into a new copy of the image.
    expect(saved.assetId).not.toBe(original);
    expect(JSON.stringify((await draft()).graph.nodes.find((n: any) => n.id === 'D').content)).toContain('"markerRef"');

    await author.getByRole('button', { name: 'Preview' }).click();
    const content = author.locator('section');
    await content.getByRole('button', { name: 'Start' }).click();
    await content.getByRole('button', { name: 'Desktop' }).click();
    await expect(content.locator('svg[role=img]')).toBeVisible();
    await content.getByLabel('Marker 1').first().hover();
    await expect(content.locator('svg[role=img] circle[fill-opacity="0.3"]')).toHaveCount(1);
    await content.locator('figure button').click();
    await expect(author.getByRole('dialog').getByRole('button', { name: 'Zoom in' })).toBeVisible();
    await author.keyboard.press('Escape');
  });
});

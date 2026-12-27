import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { seedSession, installGraph } from './browser-source-fixture.mjs';

const url = process.env.SECRETARY_TEST_URL, real = process.env.SECRETARY_REAL_SAMPLE === '1';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const directory = real ? null : await mkdtemp(join(tmpdir(), 'secretary-notes-browser-'));
await mkdir('.runtime/screenshots', { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }), errors = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url); await page.waitForTimeout(1600);
  if (await page.getByRole('button', { name: '继续', exact: true }).isVisible()) await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.waitForTimeout(500); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '秘书', exact: true }).click();
  const call = async (path, body, id) => {
    const target = new URL(`/api/cognitive-secretary/${path}`, url); if (id) target.searchParams.set('secretaryId', id);
    const response = body === undefined ? await page.request.get(target.href) : await page.request.post(target.href, { data: body });
    const result = await response.json(); assert.equal(response.status(), 200, JSON.stringify(result)); return result;
  };
  let id, sourceId, originalState;
  if (real) {
    id = 'legacy'; sourceId = 'case-two-stability-1fe861c00333';
    originalState = (await call('state', undefined, id)).state;
    await page.getByRole('button', { name: '进入 长稳测试秘书', exact: true }).click();
  } else {
    const title = `文档预览测试 ${Date.now()}`;
    ({ id } = await call('create', { name: title, sources: [await seedSession(page)] }));
    sourceId = await installGraph(page, id);
    const state = () => call('state', undefined, id).then(r => r.state);
    const files = {
      'Guide.md': '# 笔记预览\n\n## 已验证的结论\n\n- 保留原始证据\n- 关联任务\n\n| 场景 | 状态 |\n| --- | --- |\n| 长稳 | 观察中 |\n\n```js\nconst status = "running";\n```\n',
      'metrics.csv': 'name,value\n"a,b",42\nnormal,100',
      'trace.log': 'INFO sample ready\nWARN observation pending',
      'page.html': '<h1>HTML 文档</h1><p>预览正文</p><script>throw Error("unsafe")</script><img src="https://invalid.example/tracker">',
      'image.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=', 'base64'),
    };
    const add = async (name, content) => {
      const path = join(directory, name); await writeFile(path, content);
      return call('document-add', { sourceId, path, title: name, parentId: 'd-100', expectedRevision: (await state()).revision }, id);
    };
    for (const [name, content] of Object.entries(files)) await add(name, content);
    const workbook = new ExcelJS.Workbook(); workbook.addWorksheet('Metrics').addRows([['name', 'value'], ['one', 42]]); workbook.addWorksheet('Other').addRows([['extra', 7]]);
    await add('metrics.xlsx', await workbook.xlsx.writeBuffer());
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX preview verified</w:t></w:r></w:p></w:body></w:document>');
    await add('report.docx', await zip.generateAsync({ type: 'nodebuffer' }));
    const drawing = '0.15 0.5 0.35 rg 30 40 240 80 re f';
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R >>', `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`];
    let pdf = '%PDF-1.4\n', offsets = [0];
    for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; }
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    await add('sample.pdf', pdf);
    // The hub reloads external changes automatically every five seconds.
    await page.getByRole('button', { name: `进入 ${title}`, exact: true }).click();
  }
  await page.getByRole('button', { name: '文稿库', exact: true }).click();
  const selector = page.getByRole('combobox', { name: '笔记会话' });
  if (await selector.count()) await expect(selector).toHaveValue(sourceId);
  else await expect(page.locator('.cs-note-filters .cs-fixed-source')).toBeVisible();
  await expect(page.locator('.cs-note-card')).toHaveCount(real ? 4 : 9);
  const navLabels = await page.locator('.cs-tabs > button').allTextContents();
  assert.equal(navLabels.at(-2), '秘书设置'); assert.equal(navLabels.at(-1), '文稿库');
  await page.screenshot({ path: `.runtime/screenshots/notes-${real ? 'case-two' : 'fixtures'}-cards.png` });
  await page.getByRole('button', { name: `打开文档 ${real ? '排查中记录v0.2' : 'Guide.md'}`, exact: true }).click();
  await expect(page.locator('.cs-document-body h1').first()).toBeVisible();
  await page.screenshot({ path: `.runtime/screenshots/notes-${real ? 'case-two' : 'fixtures'}-preview.png` });
  await page.getByRole('button', { name: 'Markdown', exact: true }).click();
  await expect(page.getByLabel('Markdown 正文')).toBeVisible();
  if (!real) {
    await page.getByLabel('Markdown 正文').fill('# 更新后的笔记\n\n**修正已验证**\n');
    await page.getByRole('button', { name: '预览', exact: true }).click();
    await expect(page.locator('.cs-document-body strong')).toHaveText('修正已验证');
    await page.getByRole('button', { name: '保存 Markdown', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    assert.match(await readFile(join(directory, 'Guide.md'), 'utf8'), /更新后的笔记/);
    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    await page.getByLabel('Markdown 正文').fill('# 草稿');
    await page.getByRole('button', { name: '对象目录', exact: true }).click();
    await page.getByRole('button', { name: '文稿库', exact: true }).click();
    await expect(page.getByLabel('Markdown 正文')).toHaveValue('# 草稿');
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '保留当前修改？' })).toBeVisible();
    await page.getByRole('button', { name: '继续编辑', exact: true }).click();
    await page.reload(); await page.waitForTimeout(1600);
    if (!(await page.locator('.cs-app').count())) await page.getByRole('button', { name: '秘书', exact: true }).click();
    if (await page.locator('.cs-hub').count()) await page.getByRole('button', { name: `进入 ${(await call('secretaries')).find(s => s.id === id).name}`, exact: true }).click();
    await page.getByRole('button', { name: '文稿库', exact: true }).click();
    await page.getByRole('button', { name: '打开文档 Guide.md', exact: true }).click();
    await expect(page.getByLabel('Markdown 正文')).toHaveValue('# 草稿');
    await page.getByRole('button', { name: '保存 Markdown', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    await page.getByLabel('Markdown 正文').fill('# 未覆盖草稿');
    await writeFile(join(directory, 'Guide.md'), '# External change');
    await page.getByRole('button', { name: '保存 Markdown', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('外部修改');
    await expect(page.getByLabel('Markdown 正文')).toHaveValue('# 未覆盖草稿');
    assert.equal(await readFile(join(directory, 'Guide.md'), 'utf8'), '# External change');
    await page.getByRole('button', { name: '重新载入文档', exact: true }).click();
    await page.getByRole('button', { name: '放弃修改并继续', exact: true }).click();
    await expect(page.locator('.cs-document-body h1')).toHaveText('External change');
  }
  await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
  if (real) {
    await page.getByRole('button', { name: '打开文档 新机运行资料 · 脚本、日志与CSV', exact: true }).click();
    await expect(page.locator('.cs-document-unavailable')).toContainText('/root/tools/logs/metrics.csv');
    await page.screenshot({ path: '.runtime/screenshots/notes-case-two-external.png' });
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
  } else {
    await page.getByRole('button', { name: '打开文档 sample.pdf', exact: true }).click();
    await expect(page.locator('.cs-pdf-preview')).toBeVisible();
    await expect(page.locator('.cs-pdf-preview canvas')).toHaveAttribute('data-rendered', '1');
    assert.ok(await page.locator('.cs-pdf-preview canvas').evaluate(c => { const values = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < values.length; i += 4) if (values[i + 1] > values[i] + 40 && values[i + 1] > values[i + 2] + 20) return true; return false; }));
    await page.getByRole('button', { name: '放大 PDF', exact: true }).click();
    await expect.poll(() => page.locator('.cs-pdf-preview canvas').evaluate(c => c.style.width)).toBe('375px');
    await expect(page.locator('.cs-pdf-preview canvas')).toHaveAttribute('data-rendered', '1');
    await page.getByRole('button', { name: '缩小 PDF', exact: true }).click();
    await expect.poll(() => page.locator('.cs-pdf-preview canvas').evaluate(c => c.style.width)).toBe('300px');
    await page.screenshot({ path: '.runtime/screenshots/notes-pdf.png' });
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
    for (const [name, selector, expected] of [['metrics.csv', '.cs-sheet-preview', 'a,b'], ['metrics.xlsx', '.cs-sheet-preview', '42'], ['report.docx', '.cs-document-body', 'DOCX preview verified'], ['trace.log', '.cs-document-text', 'WARN observation pending'], ['page.html', '.cs-document-body', '预览正文']]) {
      await page.getByRole('button', { name: `打开文档 ${name}`, exact: true }).click();
      await expect(page.locator(selector)).toContainText(expected);
      if (name === 'metrics.xlsx') { await page.getByLabel('文档工作表').selectOption('1'); await expect(page.locator('.cs-sheet-preview')).toContainText('extra'); }
      if (name === 'page.html') assert.equal(await page.locator('.cs-document-body script,.cs-document-body img').count(), 0);
      await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
    }
    await page.getByRole('button', { name: '打开文档 image.png', exact: true }).click();
    await expect(page.locator('.cs-image-preview img')).toBeVisible();
    await expect.poll(() => page.locator('.cs-image-preview img').evaluate(i => i.naturalWidth)).toBe(1);
    const download = page.waitForEvent('download'); await page.getByRole('button', { name: '下载文档', exact: true }).click(); assert.equal((await download).suggestedFilename(), 'image.png');
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
    await page.getByLabel('搜索文档').fill('metrics'); await expect(page.locator('.cs-note-card')).toHaveCount(2);
    await page.getByLabel('搜索文档').fill('');
    await page.getByRole('button', { name: '添加文档', exact: true }).click();
    await page.getByRole('dialog').getByLabel('文档名称').fill('新建笔记');
    await page.getByRole('dialog').getByLabel('文档导图位置').selectOption('d-100');
    await page.getByRole('dialog').getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.locator('.cs-document-body h1')).toHaveText('新建笔记');
    await page.getByRole('button', { name: '在导图中查看', exact: true }).click();
    await expect(page.locator('.cs-node.selected')).toContainText('新建笔记');
    await page.getByRole('button', { name: '文稿库', exact: true }).click();
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
  }
  for (const width of [1600, 1280]) {
    await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: `.runtime/screenshots/notes-${real ? 'case-two' : 'fixtures'}-${width}.png` });
    await page.getByRole('button', { name: `打开文档 ${real ? '长稳测试稿' : 'Guide.md'}`, exact: true }).click();
    await expect(page.locator('.cs-document-body')).toBeVisible();
    const bounds = await page.locator('.cs-reader-title,.cs-reader-heading > .cs-actions').evaluateAll(nodes => nodes.map(n => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
    assert.ok(bounds[0].right <= bounds[1].left);
    await page.screenshot({ path: `.runtime/screenshots/notes-reader-${real ? 'case-two' : 'fixtures'}-${width}.png` });
    await page.getByRole('button', { name: '返回文档列表', exact: true }).click();
  }
  if (real) assert.deepEqual((await call('state', undefined, id)).state, originalState);
  await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''));
  await page.screenshot({ path: `.runtime/screenshots/notes-${real ? 'case-two' : 'fixtures'}-dark.png` });
  assert.deepEqual(errors, []);
  console.log(`PASS notes ${real ? 'real sample, read-only, unchanged state' : 'editing, draft retention, conflict, create, map link, CSV/XLSX/DOCX/HTML/text/image, download'}; desktop 1600/1280`);
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0]; if (page) { await page.screenshot({ path: '.runtime/screenshots/notes-failure.png' }); console.error(await page.locator('.cs-app').ariaSnapshot()); }
  throw error;
} finally { await browser.close(); }

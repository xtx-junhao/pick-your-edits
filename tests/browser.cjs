// Optional end-to-end tests. Requires Playwright and an installed Chromium browser.
// Run: node tests/browser.cjs [channel]   (for example, msedge or chrome).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

const builder = path.resolve(__dirname, '../scripts/build_review.py');
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const sourceName = 'fixture-hidden-source.txt';
const previewName = 'fixture-hidden-preview.png';
const title = 'Notes </script> & <em>labels</em>';
const note = 'A single sample was recorded at noon.';
const draft = 'Unselected working idea';
const privateBytes = Buffer.from('unselected attachment');
const chosenBytes = Buffer.from('selected attachment');
const errors = [];
let count = 0;
function pass(name) {
  console.log('ok', ++count, name);
}

function fixtures(dir) {
  fs.writeFileSync(path.join(dir, sourceName), 'Synthetic notes');
  fs.writeFileSync(path.join(dir, previewName), pixel);
  const items = [
    {id:'A', title:'Observations', where:'p. 1', issue:'Clarify the sample.',
      options:['Short','Detailed'], rows:[
        {label:'English', lang:'en', before:'A sample was recorded.', after:['One sample was recorded.', 'One sample was recorded at noon.']},
        {label:'中文', lang:'zh-CN', before:'记录了样本。', after:['记录了一个样本。','中午记录了一个样本。']}
      ]},
    {id:'B', title:'Preview', where:'Fig. 1', issue:'Add a caption.', rows:[
      {label:'Figure', before:{image:previewName}, after:[{image:previewName,text:'Sample'}]}
    ]},
    {id:'C', title:'Appendix', where:'p. 2', issue:'Move note.', rows:[
      {label:'Remove', before:'Old note', after:[null]},
      {label:'Insert', before:null, after:['New note']}
    ]}
  ];
  function build(name, ui, previous) {
    const file = name + '.json';
    fs.writeFileSync(path.join(dir, file), JSON.stringify({title,ui,sources:[sourceName],items}));
    const html = name + '.html';
    execFileSync(process.env.PYTHON || 'python', [builder, file, html, ...(previous ? ['--previous',previous] : [])], {cwd:dir});
    return pathToFileURL(path.join(dir, html)).href;
  }
  const first = build('first','en');
  const chinese = build('zh','zh');
  items[1].rows[0].after[0].text = 'Updated caption';
  const next = build('next','en','first.html');
  return {first,chinese,next};
}

async function download(page, id) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(id)]);
  return fs.readFileSync(await file.path(), 'utf8');
}

async function review(page, urls) {
  const ready = () => page.waitForSelector('body:not([inert]) #rows .pair');
  const text = id => page.textContent(id);
  const state = () => text('#state');
  const click = id => page.click(id);
  const edit = async value => {
    await click('.edit-trigger');
    await page.locator('.inline-text').first().fill(value);
  };
  const save = async button => {
    await click(button);
    await page.waitForSelector('#edit-actions', {state:'hidden'});
  };
  const jump = value => page.selectOption('#jump',value);
  const close = () => click('#list [data-close]');
  await page.goto(urls.first);
  await ready();
  assert.equal(await page.title(), title);
  assert.equal(await text('#product'), 'Pick Your Edits');
  assert.equal(await page.locator('#paper em').count(),0);
  assert.equal(await state(),'Pending');
  assert.doesNotMatch(await text('#review-data'), /fixture-hidden/);
  assert.ok(await page.locator('#rows ins').count());
  assert.ok(await page.locator('#rows del').count());
  pass('literal markup, hidden file names and text highlighting');

  await click('#summary');
  assert.equal(await page.isVisible('#bundle'),false);
  const blank = JSON.parse(await download(page,'#selected-bundle'));
  assert.equal(blank.ownVersions.length,0);
  assert.deepEqual(blank.files,{});
  assert.ok(blank.decisions.every(d=>d.selection.kind==='pending'));
  await close();
  pass('a new review exports pending decisions without images or drafts');

  for (const [value,expected] of [['zh',['中文']],['en',['English']],['both',['English','中文']]]) {
    await page.selectOption('#reading-language',value);
    assert.deepEqual(await page.locator('.pair:visible h3').allTextContents(),expected);
  }
  await click('.peek[data-option="1"]');
  assert.equal(await state(),'Pending');
  assert.match(await text('#rows'),/at noon/);
  await click('.adopt[data-option="0"]');
  await click('.peek[data-option="1"]');
  assert.match(await state(), /Short/);
  await click('#summary');
  const chosen = JSON.parse(await download(page,'#selected-bundle'));
  assert.equal(chosen.decisions[0].option,'Short');
  assert.equal(chosen.decisions[0].selection.n,0);
  await close();
  await click('#undo');
  assert.equal(await state(),'Pending');
  pass('language filtering, independent preview, accept and undo');

  await edit(draft);
  await click('#next');
  await click('#stay');
  assert.equal(await page.locator('.inline-text').first().inputValue(),draft);
  await save('#save-only');
  assert.equal(await state(),'Pending');
  await edit(note);
  await save('#commit');
  assert.match(await state(),/Accepted/);
  await page.reload();
  await ready();
  assert.match(await state(),/Accepted/);
  assert.ok((await text('#rows')).includes(note));
  pass('unsaved edit guard, draft, accepted custom version and reload');

  await click('#next');
  await page.locator('.preview').first().click();
  await page.locator('#large').evaluate(img => img.decode());
  await click('#zoom [data-close]');
  const attach = async (body, bytes, button) => {
    await edit(body);
    const files = page.locator('.inline-media input[type=file]');
    await files.nth(0).setInputFiles({name:'fixture-hidden-replacement.png',mimeType:'image/png',buffer:pixel});
    await files.nth(1).setInputFiles({name:'fixture-hidden-data.csv',mimeType:'text/csv',buffer:bytes});
    await save(button);
  };
  await attach('Old preview',privateBytes,'#save-only');
  await attach('Chosen preview',chosenBytes,'#commit');
  assert.doesNotMatch(await text('#rows'),/fixture-hidden/);
  await click('.peek[data-option="1"]');
  assert.match(await text('#rows'),/Old preview/);
  await click('#summary');
  await click('#pending-only');
  assert.deepEqual(await page.locator('#decision-index button span:first-child').allTextContents(),['C']);
  const report = await download(page,'#download');
  assert.ok(report.includes(note) && !report.includes(draft));
  assert.doesNotMatch(report,/fixture-hidden/);
  pass('preview, file selection, pending filter and text export');

  const selected = JSON.parse(await download(page,'#selected-bundle'));
  const backup = JSON.parse(await download(page,'#bundle'));
  assert.equal(selected.scope,'selected');
  assert.equal(backup.scope,'backup');
  assert.equal(selected.edition,blank.edition);
  assert.ok(selected.ownVersions.every(v=>!Object.hasOwn(v,'created')));
  for (const data of [selected,backup]) {
    assert.doesNotMatch(JSON.stringify(data),/fixture-hidden/);
    assert.deepEqual(data.decisions.map(d=>d.selection.kind),['own','own','pending']);
    const versions = data.decisions.slice(0,2).map(d=>data.ownVersions.find(v=>v.uid===d.selection.uid));
    assert.equal(versions[0].rows[0].text,note);
    assert.equal(versions[0].rows[1].text,'中午记录了一个样本。');
    const row = versions[1].rows[0];
    const contents = key => Buffer.from(data.files[key].data.split(',')[1],'base64');
    assert.deepEqual(contents(row.image),pixel);
    assert.deepEqual(contents(row.source),chosenBytes);
  }
  assert.equal(selected.ownVersions.length,2);
  assert.equal(backup.ownVersions.length,4);
  assert.equal(Object.keys(selected.files).length,2);
  for (const value of [draft,privateBytes.toString('base64')]) {
    assert.ok(!JSON.stringify(selected).includes(value));
    assert.ok(JSON.stringify(backup).includes(value));
  }
  pass('selected export omits unused drafts and attachments, private backup preserves them');
  await close();
  await jump('2');
  await click('#keep');
  await page.goto(urls.next);
  await ready();
  await jump('0');
  assert.ok((await text('#rows')).includes(note));
  assert.match(await state(),/Accepted/);
  await jump('1');
  assert.equal(await state(),'Pending');
  assert.equal(await page.locator('.adopt').count(),1);
  await jump('2');
  assert.equal(await state(),'Keep original');
  await click('#undo');
  await jump('0');
  await click('#undo');
  await page.reload();
  await ready();
  assert.equal(await state(),'Pending');
  await jump('2');
  assert.equal(await state(),'Pending');
  pass('only unchanged items migrate and cleared decisions stay cleared');

  await page.goto(urls.chinese);
  await ready();
  assert.equal(await text('#product'), '改稿我选 · Pick Your Edits');
  assert.equal(await state(),'待审');
  await page.setViewportSize({width:375,height:812});
  await page.selectOption('#reading-layout','stacked');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await click('#keep');
  assert.equal(await state(),'保留原文');
  pass('Chinese UI, independent edition and narrow stacked layout');

  await edit('   ');
  await click('#commit');
  await page.waitForSelector('#edit-error:not(:empty)');
  assert.equal(await state(),'保留原文');
  await click('#cancel-edit');
  await click('#drop');
  pass('whitespace cannot silently remove a text row');

  await page.selectOption('#reading-language','en');
  await page.locator('.edit-trigger:visible').click();
  await page.locator('.delete-row:visible').check();
  await save('#commit');
  await click('#summary');
  const deleted = JSON.parse(await download(page,'#selected-bundle'));
  const rows = deleted.ownVersions[0].rows;
  assert.equal(rows[0],null);
  assert.equal(rows[1].text,'记录了一个样本。');
  await close();
  pass('explicit deletion preserves the hidden translation in the export');

  await page.addInitScript(() => {
    for (const key of ['localStorage','indexedDB']) {
      Object.defineProperty(window,key,{get(){throw new DOMException('Unavailable','SecurityError');}});
    }
  });
  await page.goto(urls.first);
  await ready();
  await edit(note);
  await save('#commit');
  assert.match(await text('#save-info'),/limited/i);
  await click('#summary');
  assert.ok((await download(page,'#selected-bundle')).includes(note));
  pass('in-memory editing and export when storage is unavailable');
}

async function main() {
  const root = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(root,'desk-test-'));
  let browser;
  try {
    const urls = fixtures(temp);
    // Use an isolated profile and a pipe, with Chromium's security defaults intact.
    browser = await chromium.launch({
      channel:process.argv[2], chromiumSandbox:true, ignoreDefaultArgs:true,
      args:['--user-data-dir='+path.join(temp,'profile'),'--headless','--no-first-run',
            '--no-default-browser-check','--remote-debugging-pipe','--no-startup-window','--disable-background-networking']
    });
    console.log('Chromium',browser.version());
    const context = await browser.newContext({offline:true, acceptDownloads:true});
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if (/^(https?|wss?):/.test(r.url())) errors.push('External request');});
    await review(page,urls);
    assert.deepEqual(errors,[]);
    pass('no page errors or observed external requests');
    await context.close();
  } finally {
    if (browser) await browser.close();
    if (path.dirname(temp)===root && path.basename(temp).startsWith('desk-test-')) {
      fs.rmSync(temp,{force:true,recursive:true,maxRetries:5});
    }
  }
}

// A browser process can disappear before a pending promise settles.
// Do not report success until every group and cleanup have completed.
let completed = false;
process.on('beforeExit', () => {
  if (!completed && !process.exitCode) {
    console.error('Browser run stopped early after',count,'groups.');
    process.exitCode=1;
  }
});
main().then(()=>{
  assert.equal(count,12);
  completed=true;
}).catch(err=>{ console.error(err,...errors); process.exitCode=1; });

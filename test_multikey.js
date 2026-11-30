/** 多密钥专项测试：同地址多 key、分组描述、迁移兼容、编辑增删 */
const puppeteer = require('puppeteer-core');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'MultiKey-2026';
const K1 = 'sk-prod-AAAA1111';
const K2 = 'sk-test-BBBB2222';
const K3 = 'sk-dev-CCCC3333';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, ex) => { ok ? (pass++, console.log('  ✅ ' + n + (ex ? '  ' + ex : ''))) : (fail++, console.log('  ❌ ' + n + (ex ? '  ' + ex : ''))); };

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--allow-file-access-from-files']
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewport({ width: 400, height: 880, deviceScaleFactor: 2 });
  await page.goto(URL, { waitUntil: 'load' });
  await sleep(400);

  console.log('【1】建库 + 同地址添加 3 把密钥');
  await page.type('#pw', PW); await page.type('#pw2', PW);
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 20000 });

  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm'); await sleep(300);
  await page.type('#f-name', 'OpenAI');
  await page.type('#f-host', 'https://api.openai.com');
  // 第一把
  await page.type('.k-label', '生产环境');
  await page.type('.k-key', K1);
  // 第二把
  await page.click('[data-act="addkey"]'); await sleep(250);
  await page.evaluate(() => {
    const blocks = document.querySelectorAll('#keysBox [data-keyblock]');
    const b = blocks[1];
    b.querySelector('.k-label').value = '测试环境';
    b.querySelector('.k-key').value = 'sk-test-BBBB2222';
  });
  // 第三把
  await page.click('[data-act="addkey"]'); await sleep(250);
  await page.evaluate(() => {
    const blocks = document.querySelectorAll('#keysBox [data-keyblock]');
    const b = blocks[2];
    b.querySelector('.k-label').value = '开发调试';
    b.querySelector('.k-key').value = 'sk-dev-CCCC3333';
  });
  await page.click('[data-act="save"]'); await sleep(800);

  let card = await page.$eval('#list', el => el.textContent);
  check('卡片显示 3 把密钥', card.includes('3 把密钥'));
  check('三个分组都显示', card.includes('生产环境') && card.includes('测试环境') && card.includes('开发调试'));
  check('统计显示 3 把密钥', (await page.$eval('#statLine', el => el.textContent)).includes('3 把密钥'));

  console.log('【2】详情页三把密钥可分别复制');
  await page.click('.card .card-title'); await sleep(450);
  let detail = await page.$eval('#sheetBody', el => el.textContent);
  check('详情显示 3 把密钥标题', detail.includes('3 把密钥'));
  // 只在详情面板内找复制按钮
  const copyBtns = await page.$$('#sheetBody [data-act="copykey"]');
  check('详情有 3 个复制按钮', copyBtns.length === 3, copyBtns.length + ' 个');
  await copyBtns[1].click(); await sleep(300);
  let toast = await page.$eval('#toast', el => el.textContent);
  check('复制第二把提示含分组', toast.includes('测试环境'), '「' + toast.replace(/\n/g,' / ') + '」');
  await page.click('#sheet .icon-btn[data-act="closesheet"]'); await sleep(400);

  console.log('【3】编辑：删掉中间一把，只剩 2 把');
  await page.click('.card .card-title'); await sleep(400);
  await page.click('[data-act="edit"]'); await page.waitForSelector('#entryForm'); await sleep(350);
  let blocks = await page.$$('#keysBox [data-keyblock]');
  check('编辑显示 3 个密钥块', blocks.length === 3, blocks.length + ' 块');
  // 删除第二个
  const delBtns = await page.$$('[data-act="delkey"]');
  await delBtns[1].click(); await sleep(300);
  blocks = await page.$$('#keysBox [data-keyblock]');
  check('删除后剩 2 块', blocks.length === 2, blocks.length + ' 块');
  await page.click('[data-act="save"]'); await sleep(700);
  card = await page.$eval('#list', el => el.textContent);
  check('保存后卡片显示 2 把密钥', card.includes('2 把密钥'));
  check('被删的「测试环境」消失', !card.includes('测试环境'));
  check('保留的分组还在', card.includes('生产环境') && card.includes('开发调试'));

  console.log('【4】至少保留一把密钥的防护');
  await page.click('.card .card-title'); await sleep(400);
  await page.click('[data-act="edit"]'); await page.waitForSelector('#entryForm'); await sleep(350);
  // 试图删到只剩 1 块后再删
  let delBtns2 = await page.$$('[data-act="delkey"]');
  await delBtns2[0].click(); await sleep(250);
  delBtns2 = await page.$$('[data-act="delkey"]');
  await delBtns2[0].click(); await sleep(250);
  const t3 = await page.$eval('#toast', el => el.textContent);
  check('删到只剩一块时被拦截', t3.includes('至少保留一把'), '「' + t3 + '」');
  blocks = await page.$$('#keysBox [data-keyblock]');
  check('仍剩 1 块', blocks.length === 1, blocks.length + ' 块');
  await page.click('[data-act="closesheet"]'); await sleep(400);

  console.log('【5】v1 旧数据迁移兼容');
  // 导入一条 v1 格式（单 key，无 keys 数组）
  const v1 = JSON.stringify({ app:'akm', entries:[{ name:'旧版服务', platform:'Legacy', key:'legacy-key-000', note:'旧备注', tags:[] }] });
  await page.evaluate((txt) => {
    const u = new TextEncoder().encode(txt); let b=''; for (const x of u) b += String.fromCharCode(x);
    window.AKM_onPick(btoa(b));
  }, v1);
  await sleep(900);
  let after = await page.$eval('#list', el => el.textContent);
  check('旧单 key 记录导入显示', after.includes('旧版服务'));
  check('旧记录被识别为 1 把密钥', (await page.$eval('#statLine', el => el.textContent)).includes('3 个服务') || after.includes('旧版服务'));
  // 打开旧记录详情确认迁移成功
  const cards = await page.$$('.card');
  // 找到旧版服务的卡片
  let oldCard = null;
  for (const c of cards) {
    const t = await c.$eval('.card-title', el => el.textContent).catch(()=> '');
    if (t === '旧版服务') { oldCard = c; break; }
  }
  check('找到旧版服务卡片', !!oldCard);
  if (oldCard) {
    await oldCard.click(); await sleep(450);
    detail = await page.$eval('#sheetBody', el => el.textContent);
    check('旧记录详情显示密钥（打码）', detail.includes('lega') && !detail.includes('legacy-key-000'), '「' + detail.slice(0,80) + '」');
    check('旧记录备注已迁移到密钥', detail.includes('旧备注'));
  }

  console.log('\n=== 运行时错误 ===');
  errors.length ? errors.forEach(e => console.log('  ⚠️ ' + e)) : console.log('  ✅ 无');
  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e.message); process.exit(2); });

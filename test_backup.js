/* 密钥库 · 备份闭环测试：导出 → 重装 → 导入还原 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'Backup-Pw-2026';
const BACKUP = path.resolve(__dirname, '_test_backup.json');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, ex) => { ok ? (pass++, console.log('  ✅ ' + n + (ex ? '  ' + ex : ''))) : (fail++, console.log('  ❌ ' + n + (ex ? '  ' + ex : ''))); };

const ENTRIES = [
  { name: 'DeepSeek 开放平台', platform: 'DeepSeek', key: 'sk-ds-1111222233334444555566667777', url: 'platform.deepseek.com', tags: ['paid', 'llm'] },
  { name: '阿里云 SMS', platform: '阿里云', key: 'LTAI5tAbCdEfGhIjKlMnOpQr', url: 'ram.console.aliyun.com', tags: ['sms', 'prod'] }
];

async function createVault(page) {
  await page.waitForSelector('#lockForm:not([hidden])');
  await page.type('#pw', PW);
  await page.type('#pw2', PW);
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 20000 });
}

async function addEntry(page, e) {
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm');
  await sleep(350);
  await page.type('#f-name', e.name);
  await page.type('#f-platform', e.platform);
  await page.type('.k-key', e.key);
  await page.type('#f-url', e.url);
  await page.type('#f-tags', e.tags.join(' '));
  await page.click('[data-act="save"]');
  await sleep(600);
}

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

  console.log('\n【A】建立测试数据');
  await createVault(page);
  for (const e of ENTRIES) await addEntry(page, e);
  check('两条记录已建立', (await page.$eval('#statLine', el => el.textContent)).includes('2 个服务'));

  console.log('\n【B】导出加密备份');
  const raw = await page.evaluate(() => localStorage.getItem('akm.vault.v1'));
  fs.writeFileSync(BACKUP, raw, 'utf8');
  const sizeKb = (Buffer.byteLength(raw) / 1024).toFixed(1);
  check('备份文件已写出', fs.existsSync(BACKUP), sizeKb + ' KB');
  check('备份不含明文密钥', !raw.includes(ENTRIES[0].key) && !raw.includes(ENTRIES[1].key));
  check('备份不含明文名称', !raw.includes('DeepSeek 开放平台'));

  console.log('\n【C】模拟换机 / 清空重装');
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'load' });
  await sleep(500);
  check('回到首次创建状态', (await page.$eval('#lockTitle', el => el.textContent)) === '创建主密码');
  await createVault(page);
  check('新库为空', (await page.$eval('#list', el => el.textContent)).includes('开始建立你的密钥库'));

  console.log('\n【D】导入加密备份');
  await page.click('[data-act="settings"]');
  await sleep(400);
  await page.click('[data-act="import"]');
  await sleep(300);
  const fileInput = await page.$('#fileIn');
  await fileInput.uploadFile(BACKUP);
  await sleep(600);
  const sheetTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('弹出解密面板', sheetTxt.includes('加密备份'), sheetTxt.includes('主密码') ? '要求输入密码' : '');

  // 先试错密码
  await page.type('#imp-pw', '错误密码');
  await page.click('[data-act="doimport"]');
  await sleep(1200);
  check('错误密码无法解密备份', (await page.$eval('#imp-msg', el => el.textContent)).includes('不对'));
  check('仍未导入任何条目', !(await page.$eval('#sheetBody', el => el.textContent)).includes('已导入'));

  // 正确密码
  await page.$eval('#imp-pw', el => { el.value = ''; });
  await page.type('#imp-pw', PW);
  await page.click('[data-act="doimport"]');
  await sleep(1600);
  const listTxt = await page.$eval('#list', el => el.textContent);
  check('两条记录已还原', ENTRIES.every(e => listTxt.includes(e.name)));
  check('标签一并还原', listTxt.includes('#llm') && listTxt.includes('#sms'));
  await page.screenshot({ path: '_shot_7_restored.png' });

  console.log('\n【E】还原后的密钥可用性');
  // 详情里展开第一条，核对密钥原文
  const cards = await page.$$('.card .card-title');
  await cards[0].click();
  await sleep(450);
  await page.click('[data-act="reveal"][data-kid]:not([data-kid=""])');
  await sleep(350);
  const detail = await page.$eval('#sheetBody', el => el.textContent);
  const found = ENTRIES.some(e => detail.includes(e.key));
  check('密钥原文完整无损', found);
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  console.log('\n【F】重复导入去重');
  await page.click('[data-act="settings"]');
  await sleep(350);
  await page.click('[data-act="import"]');
  await sleep(250);
  const fi2 = await page.$('#fileIn');
  await fi2.uploadFile(BACKUP);
  await sleep(500);
  await page.type('#imp-pw', PW);
  await page.click('[data-act="doimport"]');
  await sleep(1500);
  const t = await page.$eval('#toast', el => el.textContent);
  check('重复条目被识别并跳过', t.includes('都已存在') || t.includes('没有新条目'), '「' + t + '」');
  check('总数仍为 2', (await page.$eval('#statLine', el => el.textContent)).includes('2 个服务'));

  console.log('\n=== 运行时错误 ===');
  errors.length ? errors.forEach(e => console.log('  ⚠️  ' + e)) : console.log('  ✅ 无');
  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e.message); process.exit(2); });

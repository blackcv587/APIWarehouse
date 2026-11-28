/** host 字段专项测试：新增、主界面显示、复制、详情、编辑回填、搜索 */
const puppeteer = require('puppeteer-core');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'HostPw-2026';
const HOST = 'https://api.openai.com/v1';
const KEY = 'sk-proj-HOSTTEST1234567890';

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

  console.log('【1】建库');
  await page.type('#pw', PW);
  await page.type('#pw2', PW);
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 20000 });

  console.log('【2】新增一条含 API 主机的密钥');
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm');
  await sleep(300);
  check('表单有 API 主机输入框', !!(await page.$('#f-host')));
  await page.type('#f-name', 'OpenAI 主账号');
  await page.type('#f-platform', 'OpenAI');
  await page.type('#f-host', HOST);
  await page.type('#f-key', KEY);
  await page.click('[data-act="save"]');
  await sleep(700);

  console.log('【3】主界面显示与复制');
  const card = await page.$eval('#list', el => el.textContent);
  check('卡片显示主机地址', card.includes(HOST));
  check('卡片显示「复制地址」按钮', card.includes('复制地址'));
  await page.click('[data-act="copyhost"]');
  await sleep(300);
  const t = await page.$eval('#toast', el => el.textContent);
  check('复制后提示包含地址', t.includes(HOST) && t.includes('已复制主机地址'), '「' + t.replace(/\n/g, ' / ') + '」');
  await page.screenshot({ path: '_shot_host_card.png' });

  console.log('【4】详情页显示主机并可复制');
  await page.click('.card .card-title');
  await sleep(450);
  const detail = await page.$eval('#sheetBody', el => el.textContent);
  check('详情显示「API 主机」', detail.includes('API 主机') && detail.includes(HOST));
  check('详情也有复制地址按钮', (await page.$$('[data-act="copyhost"]')).length >= 1);
  await page.screenshot({ path: '_shot_host_detail.png' });
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  console.log('【5】编辑回填');
  await page.click('.card .card-title');
  await sleep(400);
  await page.click('[data-act="edit"]');
  await page.waitForSelector('#entryForm');
  await sleep(350);
  check('编辑表单回填主机', (await page.$eval('#f-host', el => el.value)) === HOST);

  console.log('【6】搜索能匹配主机');
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(300);
  await page.type('#q', 'api.openai.com');
  await sleep(300);
  check('按主机地址搜索命中', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 主账号'));
  await page.click('[data-act="qclear"]');
  await sleep(200);

  console.log('【7】旧数据兼容（无 host 字段）');
  const plain = JSON.stringify({ app: 'akm', entries: [{ name: '旧记录', platform: 'Legacy', key: 'legacy-key-000', note: '', tags: [] }] });
  await page.evaluate((txt) => {
    const bytes = new TextEncoder().encode(txt);
    let bin = ''; for (const x of bytes) bin += String.fromCharCode(x);
    window.AKM_onPick(btoa(bin));
  }, plain);
  await sleep(900);
  const bodyTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('明文导入未弹解密面板', !bodyTxt.includes('备份的主密码'));
  const after = await page.$eval('#list', el => el.textContent);
  check('旧格式条目（无 host）正常导入显示', after.includes('旧记录') && after.includes('Legacy'));

  console.log('\n=== 运行时错误 ===');
  errors.length ? errors.forEach(e => console.log('  ⚠️ ' + e)) : console.log('  ✅ 无');
  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e.message); process.exit(2); });

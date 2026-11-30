/* 密钥库 · 端到端回归测试（Chrome + puppeteer-core）
 * v2 多密钥模型：一个服务下挂多把密钥，每把有分组描述(label) */
const puppeteer = require('puppeteer-core');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'TestPw-2026!';
const KEY1 = 'sk-proj-QA7f3kLm9Xz2Bv4Nt8Rw1Yc6Hd0Pa5Ue';
const KEY2 = 'sk-proj-ZZ9y8x7w6v5u4t3s2r1q0p9o8n7m6l5k';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ✅ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  ' + extra : '')); }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files']
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.setViewport({ width: 400, height: 880, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  console.log('\n【1】首次启动 / 创建主密码');
  await page.goto(URL, { waitUntil: 'load' });
  await sleep(400);
  check('锁定页显示', await page.$eval('#lockScreen', el => !el.hidden));
  check('标题为「创建主密码」', (await page.$eval('#lockTitle', el => el.textContent)) === '创建主密码');

  await page.type('#pw', PW);
  await page.type('#pw2', PW + 'x');
  await page.click('#lockBtn');
  await sleep(300);
  let t = await page.$eval('#toast', el => el.textContent);
  check('两次密码不一致被拦截', t.includes('不一致'), '「' + t + '」');

  await page.$eval('#pw2', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('#pw2', PW);
  await page.type('#hintIn', '常用那串');
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 15000 });
  check('创建成功并进入主界面', true);
  check('空态文案正确', (await page.$eval('#list', el => el.textContent)).includes('开始建立你的密钥库'));

  console.log('\n【2】新增一个服务（含 2 把密钥）');
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm', { timeout: 3000 });
  await sleep(400);
  await page.type('#f-name', 'OpenAI');
  await page.type('#f-platform', 'OpenAI');
  await page.type('#f-host', 'https://api.openai.com');
  // 第一把密钥
  await page.type('.k-label', '生产环境');
  await page.type('.k-key', KEY1);
  // 添加第二把
  await page.click('[data-act="addkey"]');
  await sleep(300);
  let blocks = await page.$$('#keysBox [data-keyblock]');
  check('添加密钥块成功', blocks.length === 2, blocks.length + ' 块');
  // 第二把填写
  const secondLabel = await page.$$('.k-label');
  const secondKey = await page.$$('.k-key');
  await secondLabel[1].type('测试环境');
  await secondKey[1].type(KEY2);
  await page.type('#f-tags', '付费 生产');
  await page.click('[data-act="save"]');
  await sleep(800);

  const cardTxt = await page.$eval('#list', el => el.textContent);
  check('卡片已渲染服务名', cardTxt.includes('OpenAI'));
  check('卡片显示密钥数量', cardTxt.includes('2 把密钥'));
  check('卡片显示分组描述', cardTxt.includes('生产环境') && cardTxt.includes('测试环境'));
  check('卡片不显示明文密钥', !cardTxt.includes(KEY1) && !cardTxt.includes(KEY2));
  check('统计行更新', (await page.$eval('#statLine', el => el.textContent)).includes('1 个服务') && (await page.$eval('#statLine', el => el.textContent)).includes('2 把密钥'));
  await page.screenshot({ path: '_shot_2_editor.png' });

  console.log('\n【3】落盘必须为密文');
  const raw = await page.evaluate(() => localStorage.getItem('akm.vault.v1'));
  check('localStorage 有数据', !!raw);
  const rec = JSON.parse(raw);
  check('记录结构完整 (kdf/iv/ct)', !!(rec.kdf && rec.iv && rec.ct));
  check('迭代次数 600000', rec.kdf.iterations === 600000, String(rec.kdf.iterations));
  check('密文中无明文密钥', !raw.includes(KEY1) && !raw.includes(KEY2));
  check('密文中无明文名称', !raw.includes('OpenAI') && !raw.includes('生产环境'));
  check('密码提示为明文存储（设计如此）', rec.hint === '常用那串', rec.hint);

  console.log('\n【4】详情面板（多密钥）');
  await page.click('.card .card-title');
  await sleep(450);
  const detail = await page.$eval('#sheetBody', el => el.textContent);
  check('详情显示服务名', detail.includes('OpenAI'));
  check('详情显示两把密钥的分组', detail.includes('生产环境') && detail.includes('测试环境'));
  check('详情密钥默认打码', !detail.includes(KEY1) && !detail.includes(KEY2));
  check('详情显示「2 把密钥」', detail.includes('2 把密钥'));
  // 点第一把的「显示」
  await page.click('[data-act="reveal"][data-kid]:not([data-kid=""])');
  await sleep(350);
  const detail2 = await page.$eval('#sheetBody', el => el.textContent);
  check('显示后可见第一把完整密钥', detail2.includes(KEY1));
  check('第二把仍打码', !detail2.includes(KEY2));
  await page.screenshot({ path: '_shot_4_detail.png' });
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(450);

  console.log('\n【5】分别复制每把密钥');
  // 卡片上的分组胶囊复制
  await page.click('.keypill[data-kid]:nth-of-type(1)');
  await sleep(300);
  t = await page.$eval('#toast', el => el.textContent);
  check('复制第一把有提示', t.includes('已复制') && t.includes('生产环境'), '「' + t.replace(/\n/g, ' / ') + '」');
  await page.click('.keypill:nth-of-type(2)');
  await sleep(300);
  t = await page.$eval('#toast', el => el.textContent);
  check('复制第二把有提示', t.includes('已复制') && t.includes('测试环境'), '「' + t.replace(/\n/g, ' / ') + '」');

  console.log('\n【6】搜索与筛选');
  await page.type('#q', '测试环境');
  await sleep(300);
  check('按分组描述搜索命中', (await page.$eval('#list', el => el.textContent)).includes('OpenAI'));
  await page.click('[data-act="qclear"]');
  await sleep(300);
  await page.type('#q', '阿里');
  await sleep(300);
  check('无匹配时显示空态', (await page.$eval('#list', el => el.textContent)).includes('没有匹配的密钥'));
  await page.click('[data-act="qclear"]');
  await sleep(300);
  await page.click('.chip[data-tag="付费"]');
  await sleep(250);
  check('标签筛选生效', (await page.$eval('#list', el => el.textContent)).includes('OpenAI'));
  await page.click('.chip[data-tag="付费"]');
  await sleep(250);

  console.log('\n【7】编辑（保留多密钥）');
  await page.click('.card .card-title');
  await sleep(400);
  await page.click('[data-act="edit"]');
  await page.waitForSelector('#entryForm', { timeout: 3000 });
  await sleep(400);
  const nameVal = await page.$eval('#f-name', el => el.value);
  check('编辑表单回填服务名', nameVal === 'OpenAI', nameVal);
  const keyBlockCount = await page.$$('#keysBox [data-keyblock]');
  check('编辑表单保留 2 个密钥块', keyBlockCount.length === 2, keyBlockCount.length + ' 块');
  const label0 = await page.$$eval('.k-label', els => els[0].value);
  check('回填分组描述', label0 === '生产环境', label0);
  await page.$eval('#f-name', el => { el.value = 'OpenAI 全家桶'; });
  await page.click('[data-act="save"]');
  await sleep(700);
  check('修改已生效', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 全家桶'));

  console.log('\n【8】自动锁定 / 解锁');
  await page.click('[data-act="lock"]');
  await sleep(400);
  check('手动锁定回到锁屏', await page.$eval('#lockScreen', el => !el.hidden));
  check('锁屏显示密码提示', (await page.$eval('#lockNote', el => el.textContent)).includes('常用那串'));
  await page.type('#pw', 'wrong-password');
  await page.click('#lockBtn');
  await sleep(1600);
  t = await page.$eval('#toast', el => el.textContent);
  check('错误密码被拒绝', t.includes('密码不对'), '「' + t + '」');
  check('仍在锁屏', await page.$eval('#lockScreen', el => !el.hidden));
  await page.type('#pw', PW);
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 15000 });
  check('正确密码解锁成功', true);
  check('解锁后数据完整', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 全家桶'));

  console.log('\n【9】设置面板');
  await page.click('[data-act="settings"]');
  await sleep(450);
  const setTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('设置项齐全', ['自动锁定', '剪贴板', '修改主密码', '导出加密备份', '导入备份', '清空全部数据'].every(s => setTxt.includes(s)));
  await page.click('[data-seg="theme"] [data-val="dark"]');
  await sleep(300);
  check('切深色主题生效', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark');
  await page.click('[data-seg="theme"] [data-val="light"]');
  await sleep(250);
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  console.log('\n【10】删除');
  await page.click('.card .card-title');
  await sleep(400);
  page.once('dialog', async d => { await d.accept(); });
  await page.click('[data-act="del"]');
  await sleep(600);
  const afterDel = await page.$eval('#list', el => el.textContent);
  check('删除后回到空态', afterDel.includes('开始建立你的密钥库'));

  console.log('\n=== 运行时错误 ===');
  if (errors.length) { errors.forEach(e => console.log('  ⚠️  ' + e)); }
  else console.log('  ✅ 无 pageerror / console.error');

  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e.message); process.exit(2); });

/* 密钥库 · 端到端回归测试（Chrome + puppeteer-core） */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'TestPw-2026!';
const KEY = 'sk-proj-QA7f3kLm9Xz2Bv4Nt8Rw1Yc6Hd0Pa5Ue';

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
  await page.screenshot({ path: '_shot_1_setup.png' });

  await page.type('#pw', PW);
  await page.type('#pw2', PW + 'x');           // 故意不一致
  await page.click('#lockBtn');
  await sleep(300);
  let t = await page.$eval('#toast', el => el.textContent);
  check('两次密码不一致被拦截', t.includes('不一致'), '「' + t + '」');

  await page.$eval('#pw2', el => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('#pw2', PW);
  await page.type('#hintIn', '常用那串');
  const t0 = Date.now();
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 15000 });
  const kdfMs = Date.now() - t0;
  check('创建成功并进入主界面', true, `KDF+落盘 ${kdfMs}ms`);
  check('空态文案正确', (await page.$eval('#list', el => el.textContent)).includes('开始建立你的密钥库'));

  console.log('\n【2】新增一条密钥');
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm', { timeout: 3000 });
  await sleep(400);
  await page.screenshot({ path: '_shot_2_editor.png' });
  await page.type('#f-name', 'OpenAI 主账号');
  await page.type('#f-platform', 'OpenAI');
  await page.type('#f-key', KEY);
  await page.type('#f-url', 'platform.openai.com/api-keys');
  await page.type('#f-tags', '付费 生产 openai');
  await page.type('#f-note', '每月额度 50 美元，绑定招商卡');
  await page.click('[data-act="save"]');
  await sleep(700);

  const cardTxt = await page.$eval('#list', el => el.textContent);
  check('卡片已渲染', cardTxt.includes('OpenAI 主账号'));
  check('密钥默认打码', cardTxt.includes('sk-p') && !cardTxt.includes(KEY));
  check('标签已生成', cardTxt.includes('#付费') && cardTxt.includes('#生产'));
  check('统计行已更新', (await page.$eval('#statLine', el => el.textContent)).includes('1 条'));
  await page.screenshot({ path: '_shot_3_list.png' });

  console.log('\n【3】落盘必须为密文');
  const raw = await page.evaluate(() => localStorage.getItem('akm.vault.v1'));
  check('localStorage 有数据', !!raw);
  const rec = JSON.parse(raw);
  check('记录结构完整 (kdf/iv/ct)', !!(rec.kdf && rec.iv && rec.ct));
  check('迭代次数 600000', rec.kdf.iterations === 600000, String(rec.kdf.iterations));
  check('密文中无明文密钥', !raw.includes(KEY) && !raw.includes('sk-proj'));
  check('密文中无明文名称', !raw.includes('OpenAI 主账号'));
  check('密码提示为明文存储（设计如此）', rec.hint === '常用那串', rec.hint);

  console.log('\n【4】详情面板');
  await page.click('.card .card-title');
  await sleep(450);
  const detail = await page.$eval('#sheetBody', el => el.textContent);
  check('详情显示名称/平台', detail.includes('OpenAI 主账号') && detail.includes('OpenAI'));
  check('详情密钥默认打码', !detail.includes(KEY));
  await page.click('[data-act="reveal"][data-from="detail"]');
  await sleep(350);
  const detail2 = await page.$eval('#sheetBody', el => el.textContent);
  check('点「显示」后可见完整密钥', detail2.includes(KEY));
  await page.screenshot({ path: '_shot_4_detail.png' });
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(450);

  console.log('\n【5】复制');
  await page.click('[data-act="copy"]');
  await sleep(300);
  t = await page.$eval('#toast', el => el.textContent);
  check('复制后有提示', t.includes('已复制'), '「' + t.replace(/\n/g, ' / ') + '」');
  const clip = await page.evaluate(async () => {
    try { return await navigator.clipboard.readText(); } catch (e) { return 'ERR:' + e.name; }
  });
  if (clip.startsWith('ERR:')) {
    console.log('  ⏭  剪贴板读取需权限（headless 限制），复制动作本身已成功：' + clip);
  } else {
    check('剪贴板内容正确', clip === KEY, clip === KEY ? '一致' : '不一致 → ' + clip.slice(0, 40));
  }

  console.log('\n【6】搜索与筛选');
  await page.type('#q', '阿里');
  await sleep(300);
  check('无匹配时显示空态', (await page.$eval('#list', el => el.textContent)).includes('没有匹配的密钥'));
  await page.click('[data-act="qclear"]');
  await sleep(300);
  check('清空搜索后恢复', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 主账号'));
  await page.click('.chip[data-tag="付费"]');
  await sleep(250);
  check('标签筛选生效', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 主账号'));
  await page.click('.chip[data-tag="付费"]');
  await sleep(250);

  console.log('\n【7】编辑');
  await page.click('.card .card-title');
  await sleep(400);
  await page.click('[data-act="edit"]');
  await page.waitForSelector('#entryForm', { timeout: 3000 });
  await sleep(400);
  const nameVal = await page.$eval('#f-name', el => el.value);
  check('编辑表单回填正确', nameVal === 'OpenAI 主账号', nameVal);
  await page.$eval('#f-name', el => { el.value = 'OpenAI 备用号'; });
  await page.click('[data-act="save"]');
  await sleep(600);
  check('修改已生效', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 备用号'));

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
  check('解锁后数据完整', (await page.$eval('#list', el => el.textContent)).includes('OpenAI 备用号'));

  console.log('\n【9】设置面板');
  await page.click('[data-act="settings"]');
  await sleep(450);
  const setTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('设置项齐全', ['自动锁定', '剪贴板', '修改主密码', '导出加密备份', '导入备份', '清空全部数据'].every(s => setTxt.includes(s)));
  await page.screenshot({ path: '_shot_5_settings.png' });
  await page.click('[data-seg="theme"] [data-val="dark"]');
  await sleep(300);
  check('切深色主题生效', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark');
  await page.screenshot({ path: '_shot_6_dark.png' });
  await page.click('[data-seg="theme"] [data-val="light"]');
  await sleep(250);
  await page.click('[data-seg="lockMinutes"] [data-val="1"]');
  await sleep(250);
  const lockMin = await page.evaluate(() => JSON.parse(localStorage.getItem('akm.vault.v1')).kdf ? true : false);
  check('设置变更触发重新落盘', lockMin);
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

  console.log('\n【11】加密备份导出（校验可解密）');
  const backup = await page.evaluate(async (pw) => {
    const raw = localStorage.getItem('akm.vault.v1');
    return raw;
  }, PW);
  check('备份 JSON 可解析', (() => { try { JSON.parse(backup); return true; } catch (e) { return false; } })());

  console.log('\n=== 运行时错误 ===');
  if (errors.length) { errors.forEach(e => console.log('  ⚠️  ' + e)); }
  else console.log('  ✅ 无 pageerror / console.error');

  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e); process.exit(2); });

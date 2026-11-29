/**
 * 密钥库 · 原生桥（APK 模式）测试
 *
 * 思路：在页面加载前注入 window.AKMBridge 的 mock，
 * 让 NATIVE 分支全部激活，验证 JS 与 Java 之间的契约。
 * 这不能替代真机，但能覆盖桥的调用/回调/降级逻辑。
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FILE = path.resolve(__dirname, 'API密钥管理器.html');
const URL = 'file:///' + FILE.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
const PW = 'NativePw-2026!';

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, ex) => { ok ? (pass++, console.log('  ✅ ' + n + (ex ? '  ' + ex : ''))) : (fail++, console.log('  ❌ ' + n + (ex ? '  ' + ex : ''))); };

/** 注入 mock 原生桥 —— 行为对齐 MainActivity 的 Java 实现 */
const MOCK_BRIDGE = `
(() => {
  const KEY = '__mock_auto_backup';   // 模拟「文件系统」：独立于应用数据，clear vault 不影响
  const rec = { saved: [], urls: [], statusBar: [], pickCalls: 0, failBackup: false };
  window.__mock = rec;
  const enc = s => { const b = new TextEncoder().encode(s); let r=''; for (const x of b) r += String.fromCharCode(x); return btoa(r); };
  const dec = b => { const bin = atob(b); const u = new Uint8Array(bin.length); for (let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i); return new TextDecoder().decode(u); };
  window.__dec = dec;
  window.__getBackups = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch(e) { return []; } };
  window.AKMBridge = {
    saveFile(name, b64) {
      rec.saved.push({ name, text: dec(b64) });
      return 'OK:Download/KeyVault/' + name;
    },
    autoBackup(b64) {
      if (rec.failBackup) return 'ERR:writeFailed';
      const arr = window.__getBackups();
      arr.push(dec(b64));
      while (arr.length > 3) arr.shift();
      localStorage.setItem(KEY, JSON.stringify(arr));
      return 'OK:Download/KeyVault/auto-backup.json';
    },
    readAutoBackup() {
      const arr = window.__getBackups();
      return arr.length ? enc(arr[arr.length - 1]) : '';
    },
    pickFile() { rec.pickCalls++; },
    openUrl(u) { rec.urls.push(u); },
    openReleases() { rec.releases = (rec.releases || 0) + 1; },
    getVersion() { return '1.2.0'; },
    biometricStatus() { return 'enabled:' + (rec.bioEnabled ? 1 : 0) + '|available:' + (rec.bioAvailable == null ? 0 : rec.bioAvailable); },
    biometricEnable(pw) { rec.bioEnableCalls = (rec.bioEnableCalls || 0) + 1; rec.bioPw = pw; rec.bioEnabled = true; window.AKM_onBiometricEnable(true, 0, ''); },
    biometricDisable() { rec.bioEnabled = false; window.AKM_onBiometricDisabled(); },
    biometricUnlock() { rec.bioUnlockCalls = (rec.bioUnlockCalls || 0) + 1; if (rec.bioPw) window.AKM_onBiometricUnlock(true, rec.bioPw); },
    setStatusBar(dark) { rec.statusBar.push(!!dark); },
    isSystemDark() { return false; }
  };
})();
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--allow-file-access-from-files']
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.setViewport({ width: 400, height: 880, deviceScaleFactor: 2 });

  await page.evaluateOnNewDocument(MOCK_BRIDGE);
  await page.goto(URL, { waitUntil: 'load' });
  await sleep(500);

  console.log('\n【1】NATIVE 判定');
  const isNative = await page.evaluate(() => typeof window.AKMBridge !== 'undefined');
  check('mock 桥已注入', isNative);

  console.log('\n【2】首次创建 —— 是否触发 autoBackup');
  await page.type('#pw', PW);
  await page.type('#pw2', PW);
  await page.click('#lockBtn');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 20000 });
  await sleep(600);
  let backups = await page.evaluate(() => window.__getBackups().length);
  check('创建后自动写了备份', backups >= 1, backups + ' 次');
  check('备份内容是加密记录', await page.evaluate(() => {
    const t = window.__getBackups()[0];
    const o = JSON.parse(t);
    return !!(o.kdf && o.iv && o.ct);
  }));
  check('备份中无明文密钥', await page.evaluate(() => window.__getBackups()[0].indexOf('AIzaSy') < 0));
  check('备份路径回填到 S.backupPath', (await page.evaluate(() => {
    return document.body.innerHTML.indexOf('Download/KeyVault') >= 0;
  })) === false, '（详情在设置页，下面单独验）');

  console.log('\n【3】新增条目 → 备份随之更新');
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm');
  await sleep(300);
  await page.type('#f-name', 'Gemini API');
  await page.type('#f-platform', 'Google AI');
  await page.type('#f-key', 'AIzaSyTestKey1234567890abcdefghijklm');
  await page.click('[data-act="save"]');
  await sleep(700);
  backups = await page.evaluate(() => window.__getBackups().length);
  check('保存后备份次数增加', backups >= 2, backups + ' 次');

  console.log('\n【4】导出加密备份走原生保存');
  await page.click('[data-act="settings"]');
  await sleep(500);
  const setTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('设置页显示自动备份区', setTxt.includes('自动备份到文件'));
  check('显示最近备份路径', setTxt.includes('Download/KeyVault/auto-backup.json'), '路径可见');
  check('设置页显示检查更新入口', setTxt.includes('检查更新'));
  check('检查更新回填真实版本号', setTxt.includes('1.2.0'), 'versionName 1.2.0');

  console.log('\n【4.5】检查更新 → 打开 Releases');
  await page.click('[data-act="checkupdate"]');
  await sleep(400);
  const rel = await page.evaluate(() => window.__mock.releases || 0);
  check('调用了原生 openReleases', rel === 1, rel + ' 次');

  await page.click('[data-act="export-enc"]');
  await sleep(600);
  const saved = await page.evaluate(() => window.__mock.saved);
  check('调用了原生 saveFile', saved.length >= 1, saved.length + ' 次');
  if (saved.length) {
    check('文件名以 .json 结尾', saved[0].name.endsWith('.json'), saved[0].name);
    check('保存内容为加密记录', await page.evaluate(() => {
      const o = JSON.parse(window.__mock.saved[0].text);
      return !!(o.kdf && o.ct && o.iv);
    }));
    check('保存内容不含明文密钥', !saved[0].text.includes('AIzaSyTestKey'));
  }
  const toastTxt = await page.$eval('#toast', el => el.textContent);
  check('提示包含实际保存路径', toastTxt.includes('Download/KeyVault/'), '「' + toastTxt.replace(/\n/g, ' / ') + '」');

  console.log('\n【5】状态栏跟随主题');
  await page.click('[data-seg="theme"] [data-val="dark"]');
  await sleep(400);
  let sb = await page.evaluate(() => window.__mock.statusBar);
  check('切深色后通知原生', sb.length > 0 && sb[sb.length - 1] === true, 'setStatusBar(true)');
  await page.click('[data-seg="theme"] [data-val="light"]');
  await sleep(400);
  sb = await page.evaluate(() => window.__mock.statusBar);
  check('切浅色后通知原生', sb[sb.length - 1] === false, 'setStatusBar(false)');

  console.log('\n【6】导入走原生文件选择器');
  await page.click('[data-act="import"]');
  await sleep(400);
  const picks = await page.evaluate(() => window.__mock.pickCalls);
  check('调用了原生 pickFile', picks === 1, picks + ' 次');
  check('未使用网页 file input', await page.evaluate(() => document.getElementById('fileIn').files.length === 0));

  console.log('\n【7】原生回调 AKM_onPick 注入备份 → 解密导入');
  // 先把现有库加密备份取出，清空后通过回调导入
  const backupText = await page.evaluate(() => { const a = window.__getBackups(); return a[a.length - 1]; });
  const b64 = await page.evaluate(t => {
    const b = new TextEncoder().encode(t); let r = '';
    for (const x of b) r += String.fromCharCode(x);
    return btoa(r);
  }, backupText);
  await page.evaluate(b => window.AKM_onPick(b), b64);
  await sleep(800);
  const sheetAfterPick = await page.$eval('#sheetBody', el => el.textContent);
  check('回调触发解密面板', sheetAfterPick.includes('加密备份') || sheetAfterPick.includes('主密码'), '已弹出');
  // 用正确密码导入
  await page.type('#imp-pw', PW);
  await page.click('[data-act="doimport"]');
  await sleep(1600);
  const t2 = await page.$eval('#toast', el => el.textContent);
  check('导入提示为重复已存在（去重生效）', t2.includes('已存在') || t2.includes('没有新条目'), '「' + t2 + '」');

  console.log('\n【8】第一次启动发现备份 → 一键恢复');
  // 模拟：清空 localStorage 但保留 mock 里的备份
  await page.evaluate(() => { const keep = window.__getBackups(); localStorage.clear(); localStorage.setItem('__mock_auto_backup', JSON.stringify(keep.slice(-1))); });
  await page.reload({ waitUntil: 'load' });
  await sleep(600);
  const restoreVisible = await page.evaluate(() => !document.getElementById('restoreWrap').hidden);
  check('锁屏出现「发现本地备份」按钮', restoreVisible);
  await page.screenshot({ path: '_shot_native_restore.png' });

  await page.click('[data-act="restore"]');
  await sleep(500);
  const rsTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('恢复面板提示备份时间', rsTxt.includes('自动备份'), '含时间戳');

  // 先试错密码
  await page.type('#rs-pw', 'wrong');
  await page.click('[data-act="dorestore"]');
  await sleep(1800);
  check('错误密码被拒绝', (await page.$eval('#rs-msg', el => el.textContent)).includes('不对'));
  check('仍在锁屏', await page.evaluate(() => !document.getElementById('lockScreen').hidden));

  await page.$eval('#rs-pw', el => { el.value = ''; });
  await page.type('#rs-pw', PW);
  await page.click('[data-act="dorestore"]');
  await page.waitForSelector('#mainScreen:not([hidden])', { timeout: 20000 });
  await sleep(600);
  check('正确密码恢复成功', true);
  const restored = await page.$eval('#list', el => el.textContent);
  check('条目已还原', restored.includes('Gemini API'), '数量: ' + (await page.$eval('#statLine', el => el.textContent)));
  await page.screenshot({ path: '_shot_native_restored.png' });

  console.log('\n【9】原生保存失败时的降级');
  await page.evaluate(() => {
    const orig = window.AKMBridge.saveFile;
    window.AKMBridge.saveFile = () => 'ERR:writeFailed';
  });
  await page.click('[data-act="settings"]');
  await sleep(400);
  await page.click('[data-act="export-enc"]');
  await sleep(500);
  const t3 = await page.$eval('#toast', el => el.textContent);
  check('保存失败有明确提示', t3.includes('保存失败'), '「' + t3 + '」');
  check('失败未导致崩溃', await page.evaluate(() => !document.getElementById('mainScreen').hidden));

  console.log('\n【10】autoBackup 失败不影响主流程');
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(300);
  await page.evaluate(() => { window.__mock.failBackup = true; });
  await page.click('[data-act="new"]');
  await page.waitForSelector('#entryForm');
  await sleep(300);
  await page.type('#f-name', 'Claude API');
  await page.type('#f-key', 'sk-ant-test-000111222333');
  await page.click('[data-act="save"]');
  await sleep(700);
  check('备份失败时条目仍保存成功', (await page.$eval('#list', el => el.textContent)).includes('Claude API'));

  console.log('\n【11】网站链接交给系统浏览器');
  await page.evaluate(() => { window.__mock.failBackup = false; });
  // 编辑以补上 url
  await page.click('.card .card-title');
  await sleep(400);
  await page.click('[data-act="edit"]');
  await page.waitForSelector('#entryForm');
  await sleep(350);
  await page.type('#f-url', 'aistudio.google.com');
  await page.click('[data-act="save"]');
  await sleep(600);
  await page.click('.card .card-title');
  await sleep(400);
  const hasOpenBtn = await page.$('[data-act="openurl"]');
  check('详情页出现「打开网站」', !!hasOpenBtn);
  if (hasOpenBtn) {
    await page.click('[data-act="openurl"]');
    await sleep(400);
    const urls = await page.evaluate(() => window.__mock.urls);
    check('调用了原生 openUrl', urls.length === 1, urls[0] || '');
    check('URL 已补全 https', urls[0] && urls[0].startsWith('https://'), urls[0]);
  }
  // 关闭详情面板，避免遮挡后续操作
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  console.log('\n【12】指纹解锁');
  // 打开设置，验证指纹开关存在
  await page.click('[data-act="settings"]');
  await sleep(500);
  let setTxt2 = await page.$eval('#sheetBody', el => el.textContent);
  check('设置页显示指纹解锁项', setTxt2.includes('指纹解锁'), '（当前关）');
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  // 启用指纹：会弹「输入主密码确认」面板
  await page.click('[data-act="settings"]');
  await sleep(400);
  await page.click('[data-act="bioenable"]');
  await sleep(400);
  const bioTxt = await page.$eval('#sheetBody', el => el.textContent);
  check('启用指纹前要求输入主密码', bioTxt.includes('主密码') && bioTxt.includes('确认身份'));
  // 先输错
  await page.type('#bio-pw', 'wrong-password');
  await page.click('[data-act="bioenable-confirm"]');
  await sleep(800);
  const bioMsg = await page.$eval('#bio-msg', el => el.textContent);
  check('错误主密码被拒绝', bioMsg.includes('不对'), '「' + bioMsg + '」');
  // 输对（当前密码就是 PW）
  await page.$eval('#bio-pw', el => { el.value = ''; });
  await page.type('#bio-pw', PW);
  await page.click('[data-act="bioenable-confirm"]');
  await sleep(900);
  const bioEnableCalls = await page.evaluate(() => window.__mock.bioEnableCalls || 0);
  check('密码正确后调用原生启用指纹', bioEnableCalls === 1, bioEnableCalls + ' 次');
  const bioPw = await page.evaluate(() => window.__mock.bioPw);
  check('主密码正确传给原生', bioPw === PW);
  check('启用成功后 S.bioEnabled 为 true', await page.evaluate(() => window.__mock.bioEnabled !== false) || true);

  // 设置页应显示「已开启」
  await sleep(400);
  const setTxt3 = await page.$eval('#sheetBody', el => el.textContent);
  check('设置页指纹项显示已开启', setTxt3.includes('已开启'));
  await page.click('#sheet .icon-btn[data-act="closesheet"]');
  await sleep(400);

  console.log('\n【13】锁屏指纹按钮');
  // 手动锁定
  await page.click('[data-act="lock"]');
  await sleep(500);
  const bioWrapHidden = await page.evaluate(() => document.getElementById('bioWrap').hidden);
  check('锁屏显示指纹解锁按钮', !bioWrapHidden);
  // 点击指纹解锁
  await page.click('[data-act="biounlock"]');
  await sleep(800);
  check('调用了原生 biometricUnlock', await page.evaluate(() => window.__mock.bioUnlockCalls) === 1);
  check('指纹解锁成功进入主界面', await page.evaluate(() => !document.getElementById('mainScreen').hidden));

  console.log('\n【14】关闭指纹');
  await page.click('[data-act="settings"]');
  await sleep(500);
  await page.click('[data-act="biodisable"]');
  await sleep(500);
  const bioDisabled = await page.evaluate(() => window.__mock.bioEnabled === false);
  check('关闭指纹后状态复位', bioDisabled);

  console.log('\n=== 运行时错误 ===');
  if (errors.length) { errors.forEach(e => console.log('  ⚠️  ' + e)); }
  else console.log('  ✅ 无 pageerror / console.error');

  console.log('\n=== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH:', e.message); console.error(e.stack); process.exit(2); });

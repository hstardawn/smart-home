#!/usr/bin/env node
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8888').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.PASSWORD || process.env.ADMIN_PASSWORD || 'admin123';

async function loadPlaywright() {
  const packageCandidates = [
    path.join(ROOT_DIR, 'package.json'),
    path.join(ROOT_DIR, 'frontend', 'package.json'),
  ];
  const modules = ['playwright-core', 'playwright', '@playwright/test'];
  for (const packageJson of packageCandidates) {
    const localRequire = createRequire(packageJson);
    for (const moduleName of modules) {
      try {
        const resolved = localRequire.resolve(moduleName);
        const loaded = await import(pathToFileURL(resolved).href);
        const candidate = loaded.chromium ? loaded : loaded.default;
        if (candidate?.chromium) return candidate;
      } catch {
        // Try the next locally installed package candidate.
      }
    }
  }
  return null;
}

async function loginIfNeeded(page) {
  const username = page.locator('input[name="username"], input[placeholder*="用户名"], input[placeholder*="账号"]').first();
  if (await username.isVisible().catch(() => false)) {
    await username.fill(ADMIN_USER);
    const password = page.locator('input[name="password"], input[placeholder*="密码"], input[type="password"]').first();
    await password.fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /^登录$/ }).first().click();
  }
  await page.waitForSelector('.dashboard-page, .workspace-v2-root', { timeout: 15000 });
}

async function openAccountPopover(page) {
  const trigger = page.locator('button.user-avatar-btn').first();
  assert.ok(await trigger.isVisible().catch(() => false), '应存在账号入口按钮');
  await trigger.click();
  const dialog = page.locator('.account-popover').first();
  await dialog.waitFor({ state: 'visible', timeout: 5000 });
  return { trigger, dialog };
}

async function openManagementDrawer(page) {
  const trigger = page.locator(
    'button.topbar-manage-btn, button[title*="管理中心"], button:has-text("管理中心")'
  ).first();
  assert.ok(await trigger.isVisible().catch(() => false), '应存在管理中心 Drawer 入口按钮');
  await trigger.click();
  const drawer = page.locator('.management-drawer, .ant-drawer-content').first();
  await drawer.waitFor({ state: 'visible', timeout: 5000 });
  const text = await drawer.innerText();
  assert.match(text, /管理中心|场景规则|设备类型|自动化/, '管理中心 Drawer 应展示管理模块');
  return { trigger, drawer };
}

async function gotoNavigationView(page, label) {
  const button = page.locator('.v2-nav-item').filter({ hasText: label }).first();
  assert.ok(await button.isVisible().catch(() => false), `应存在工作台导航：${label}`);
  await button.click();
  await page.waitForTimeout(500);
}

async function verifyFpsDisplay(page) {
  const fpsLocator = page.locator('text=/\\bFPS\\b|帧率/i').first();
  const visible = await fpsLocator.isVisible().catch(() => false);
  let displayedFps = null;
  if (visible) {
    const text = await fpsLocator.innerText();
    const match = text.match(/(\d+(?:\.\d+)?)\s*FPS/i) || text.match(/(\d+(?:\.\d+)?)/);
    if (match) displayedFps = Number(match[1]);
  }
  const measuredFps = await page.evaluate(() => new Promise((resolve) => {
    let frames = 0;
    const started = performance.now();
    const tick = (now) => {
      frames += 1;
      if (now - started >= 1000) {
        resolve(Math.round((frames * 1000) / (now - started)));
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  assert.ok(visible, `50 件家具压测模式应显示帧率（FPS/帧率）；页面实测约 ${measuredFps} FPS`);
  if (displayedFps !== null) {
    assert.ok(displayedFps >= 30, `50 件家具模式界面帧率应 ≥ 30 FPS，实际显示 ${displayedFps}`);
  }
  return { displayedFps: displayedFps ?? measuredFps, measuredFps };
}

async function toggleLivingLight(page) {
  const directSwitch = page.getByRole('button', { name: /关闭客厅主灯|开启客厅主灯/ }).first();
  if (await directSwitch.isVisible().catch(() => false)) {
    const before = await directSwitch.getAttribute('aria-label');
    await directSwitch.click();
    await page.waitForFunction(
      (previous) => {
        const button = [...document.querySelectorAll('button[aria-label*="客厅主灯"]')][0];
        return Boolean(button && button.getAttribute('aria-label') !== previous);
      },
      before,
      { timeout: 6000 }
    );
    return;
  }

  const item = page.getByText('客厅主灯', { exact: false }).first();
  assert.ok(await item.isVisible().catch(() => false), '页面应显示客厅主灯用于设备控制验证');
  await item.click();
  const control = page.locator('button:has-text("关闭"), button:has-text("开启"), [role="switch"]').first();
  await control.waitFor({ state: 'visible', timeout: 4000 });
  await control.click();
}

async function activateHomeScene(page) {
  const homeButton = page.getByRole('button', { name: /^回家$/ }).first();
  assert.ok(await homeButton.isVisible().catch(() => false), '顶部应存在“回家”快捷场景按钮');
  await homeButton.click();
  await page.waitForFunction(
    () => {
      const active = document.querySelector('.scene-active');
      return Boolean(active && /回家/.test(active.textContent || ''))
        || /已切换|场景|回家/.test(document.querySelector('.gentle-toast')?.textContent || '');
    },
    null,
    { timeout: 8000 }
  );
}

const playwright = await loadPlaywright();
if (!playwright) {
  console.log('未找到本地 Playwright / playwright-core，跳过浏览器性能验收（不会新增依赖）。');
  process.exit(0);
}

let browser;
try {
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch {
    browser = await playwright.chromium.launch({ headless: true, channel: 'chrome', args: ['--enable-unsafe-swiftshader'] });
  }
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.addInitScript(() => {
    class MockSpeechRecognition {
      constructor() {
        this.lang = '';
        this.interimResults = false;
        this.continuous = false;
        this.maxAlternatives = 1;
        this.onstart = null;
        this.onresult = null;
        this.onerror = null;
        this.onend = null;
      }
      start() {
        setTimeout(() => {
          this.onstart?.();
          this.onresult?.({
            resultIndex: 0,
            results: {
              length: 1,
              0: { isFinal: true, length: 1, 0: { transcript: '家里现在怎么样' } },
            },
          });
          this.onend?.();
        }, 20);
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    window.SpeechRecognition = MockSpeechRecognition;
    window.webkitSpeechRecognition = MockSpeechRecognition;
  });
  const page = await context.newPage();

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await loginIfNeeded(page);

  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert.equal(viewport.width, 1366, '桌面验收视口宽度应为 1366');
  assert.equal(viewport.height, 768, '桌面验收视口高度应为 768');
  assert.ok(viewport.scrollWidth <= viewport.width + 2, `1366×768 页面不应出现横向溢出，scrollWidth=${viewport.scrollWidth}`);
  const defaultBodyText = await page.locator('body').innerText();
  assert.ok(!/50\s*件压测|模拟下次 504|过期丢弃/.test(defaultBodyText), '默认产品界面不应暴露联调与压测工具');
  assert.ok(!/http_(?:get|post|put|patch|delete)/i.test(defaultBodyText), '最近活动不应泄露原始 http_* 动作名');

  // 默认账号抽屉只保留账号操作，不出现调试注入。
  const defaultAccount = await openAccountPopover(page);
  const defaultText = await defaultAccount.dialog.innerText();
  assert.match(defaultText, /切换账号|退出登录/, '默认账号抽屉应保留账号操作');
  assert.ok(!/50\s*件压测|模拟下次 504|模拟断线/.test(defaultText), '默认模式不应显示联调工具');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // 管理员显式 ?debug=1 后才开放 50 件压测工具。
  await page.goto(`${BASE_URL}/?debug=1`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await loginIfNeeded(page);
  const debugAccount = await openAccountPopover(page);
  const enter = debugAccount.dialog.getByRole('button', { name: /50\s*件.*(压测|家具)|压力.*50/ }).first();
  assert.ok(await enter.isVisible().catch(() => false), '?debug=1 账号抽屉应显示 50 件家具压测开关');
  await enter.click();
  await page.waitForFunction(() => document.body.innerText.includes('退出 50 件压测'), null, { timeout: 8000 });
  await page.keyboard.press('Escape');

  await gotoNavigationView(page, '3D 空间');
  await page.waitForSelector('canvas', { timeout: 10000 });
  const livingRow = page.locator('.device-row').filter({ hasText: '客厅主灯' }).first();
  assert.ok(await livingRow.isVisible().catch(() => false), '空间侧栏应显示客厅主灯行');
  await livingRow.hover();
  const switchBox = await livingRow.locator('.mini-switch').first().boundingBox();
  const actionsBox = await livingRow.locator('.row-edit-actions').first().boundingBox();
  assert.ok(switchBox && actionsBox, '设备行应同时显示开关和编辑操作');
  assert.ok(
    actionsBox.x >= switchBox.x + switchBox.width - 1,
    `编辑按钮不应遮挡开关：switch=${JSON.stringify(switchBox)} actions=${JSON.stringify(actionsBox)}`
  );
  const fps = await verifyFpsDisplay(page);

  const exitAccount = await openAccountPopover(page);
  const exitStress = exitAccount.dialog.getByRole('button', { name: /退出 50 件压测/ }).first();
  assert.ok(await exitStress.isVisible().catch(() => false), '应能退出 50 件压测');
  await exitStress.click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  const agentTab = page.getByRole('tab', { name: /Agent/ }).first();
  assert.ok(await agentTab.isVisible().catch(() => false), '助手区域应提供 Agent 模式入口');
  const micButton = page.getByRole('button', { name: '语音转文字' }).first();
  assert.ok(await micButton.isVisible().catch(() => false), '助手输入框应提供语音转文字按钮');
  await agentTab.click();
  const agentInput = page.getByLabel('Agent 自然语言与规则指令');
  await micButton.click();
  await page.waitForFunction(
    () => document.querySelector('input[aria-label="Agent 自然语言与规则指令"]')?.value === '家里现在怎么样',
    null,
    { timeout: 5000 }
  );
  assert.match(await page.locator('.voice-feedback').innerText(), /语音已识别/, 'STT 应把识别结果写入输入框并提示可发送');
  await agentInput.fill('每天 22:30 关闭客厅主灯并拉开客厅纱帘');
  await page.getByRole('button', { name: '发送给 Agent' }).click();
  const rulePreview = page.locator('.agent-rule-preview').first();
  await rulePreview.waitFor({ state: 'visible', timeout: 15000 });
  const previewText = await rulePreview.innerText();
  assert.match(previewText, /自动化规则预览|关闭客厅主灯|拉开客厅纱帘|工具/, 'Agent 应展示多动作规则预览与工具调用信息');
  await rulePreview.getByRole('button', { name: '取消' }).click();
  await agentInput.fill('家里现在怎么样');
  await page.getByRole('button', { name: '发送给 Agent' }).click();
  await page.waitForFunction(
    () => document.body.innerText.includes('全屋当前状态'),
    null,
    { timeout: 15000 }
  );
  assert.equal(await page.locator('.agent-exchange').count(), 2, 'Agent 对话记录应保留上一轮交换');
  const agentAnswerText = await page.locator('.agent-exchange').last().locator('.nl-feedback-card').innerText();
  assert.match(agentAnswerText, /房间\s*\d+|设备\s*\d+/, 'Agent 全屋查询应返回汇总结果');
  await page.getByRole('tab', { name: '设备控制' }).click();

  await toggleLivingLight(page);
  await activateHomeScene(page);

  const { drawer } = await openManagementDrawer(page);
  assert.ok((await drawer.innerText()).length > 0, '管理中心 Drawer 内容不应为空');
  await drawer.getByRole('tab', { name: /环境模拟/ }).first().click();
  await page.waitForTimeout(300);
  assert.match(await drawer.innerText(), /自主环境模拟|保存模拟设置/, '管理中心应展示自主环境模拟设置');
  await drawer.getByRole('tab', { name: /场景规则/ }).first().click();
  await page.waitForTimeout(300);
  assert.match(await drawer.innerText(), /从当前状态生成/, '场景规则应提供从当前状态生成入口');
  await drawer.getByRole('button', { name: /从当前状态生成/ }).first().click();
  const sceneModal = page.locator('.ant-modal').first();
  await sceneModal.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await sceneModal.innerText(), /保存前动作预览/, '场景编辑应展示可读保存前预览');
  await sceneModal.getByRole('button', { name: /取消/ }).click();
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 1024×768 平板/投屏宽度同样不应产生横向溢出。
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(500);
  const compactWidth = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert.equal(compactWidth.width, 1024, '紧凑验收视口宽度应为 1024');
  assert.ok(compactWidth.scrollWidth <= compactWidth.width + 2, `1024×768 页面不应出现横向溢出，scrollWidth=${compactWidth.scrollWidth}`);

  console.log(`浏览器验收通过：1366×768 与 1024×768 无横向溢出，默认/调试模式隔离、Agent 多动作预览/多轮对话/全屋查询与 STT 语音输入、全屋总览、50 件家具开关、帧率显示（约 ${fps.displayedFps} FPS）、设备控制、场景、环境模拟与场景生成器正常。`);
} catch (error) {
  if (browser === undefined && /Executable doesn't exist|browserType\.launch/.test(String(error?.message))) {
    console.log(`本地 Playwright 已安装但无法启动 Chromium，跳过浏览器性能验收：${error.message}`);
    process.exitCode = 0;
  } else {
    console.error(`浏览器性能验收失败：${error.message}`);
    process.exitCode = 1;
  }
} finally {
  await browser?.close().catch(() => {});
}

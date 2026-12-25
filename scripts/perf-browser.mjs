#!/usr/bin/env node
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '');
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
    await page.getByRole('button', { name: /登录/ }).first().click();
  }
  await page.waitForSelector('.app-shell, [aria-label*="3D"], button:has-text("编辑平面图")', { timeout: 15000 });
}

async function openAccountDrawer(page) {
  const trigger = page.locator('button.user-avatar-btn, button[title*="联调"]').first();
  assert.ok(await trigger.isVisible().catch(() => false), '应存在账号与联调工具入口按钮');
  await trigger.click();
  const dialog = page.locator('.dev-popover, [role="dialog"][aria-label*="联调"]').first();
  await dialog.waitFor({ state: 'visible', timeout: 5000 });
  const text = await dialog.innerText();
  assert.match(text, /联调|压测|家具|验收/, '账号 Drawer 应展示联调与验收工具');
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

async function toggleStress50(page, dialog) {
  const enter = dialog.getByRole('button', { name: /50\s*件.*(压测|家具)|压力.*50/ }).first();
  assert.ok(await enter.isVisible().catch(() => false), '管理 Drawer 中应存在 50 件家具压测开关');
  await enter.click();
  await page.waitForFunction(
    () => document.body.innerText.includes('退出 50 件压测') || /50\s*件.*已开启/.test(document.body.innerText),
    null,
    { timeout: 8000 }
  );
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

  const { trigger, dialog } = await openAccountDrawer(page);
  await toggleStress50(page, dialog);
  const fps = await verifyFpsDisplay(page);

  const exitStress = dialog.getByRole('button', { name: /退出 50 件压测/ }).first();
  if (await exitStress.isVisible().catch(() => false)) {
    await exitStress.click();
    await page.waitForFunction(() => document.body.innerText.includes('50 件家具压测'), null, { timeout: 5000 });
  }
  await trigger.click();

  await toggleLivingLight(page);
  await activateHomeScene(page);

  const { drawer } = await openManagementDrawer(page);
  assert.ok((await drawer.innerText()).length > 0, '管理中心 Drawer 内容不应为空');

  console.log(`浏览器验收通过：1366×768 无横向溢出，登录、50 件家具开关、帧率显示（约 ${fps.displayedFps} FPS）、设备控制、场景、管理 Drawer 正常。`);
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

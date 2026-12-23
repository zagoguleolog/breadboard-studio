import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromLibrary, analysis, clickHole, design, fresh } from './helpers';

/**
 * The shipped catalog, read straight from disk. The library is supposed to absorb
 * new models without code changes (issue #32), so nothing below hardcodes how
 * many models there are — adding a definition must not turn these tests red.
 *
 * Reading the files (rather than importing the catalog package) means the tests
 * also notice when disk and app disagree — e.g. a definition file that was never
 * registered in `packages/catalog/src/index.ts`. That is why every id is asserted
 * individually: the failure names the model instead of just a wrong count.
 * "Which ids are curated" is pinned once, in packages/catalog/test/catalog.test.ts.
 */
const DEFINITIONS_DIR = join(import.meta.dirname, '..', 'packages', 'catalog', 'src', 'definitions');
const CATALOG = readdirSync(DEFINITIONS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(DEFINITIONS_DIR, f), 'utf8')) as { id: string; featured?: boolean });
const FEATURED = CATALOG.filter((d) => d.featured === true).map((d) => d.id);
const FOLDED = CATALOG.filter((d) => d.featured !== true).map((d) => d.id);

/** The models the shipped examples lean on — acceptance criterion ① of #32. */
const EXAMPLE_MODELS = ['xiao_esp32s3_sense', 'esp32s3_devkit_generic', 'oled_0_96_i2c', 'power_module_3v3', 'ttp223_module', 'sht41_breakout', 'bmp390_breakout', 'ltr390_breakout', 'sen66'];

/**
 * Kit curation: ESP32 kit parts are featured and placeable without importing JSON.
 * Upstream demo parts (TTP224 / encoder / …) stay built-in but folded by default.
 */
test.describe('内置元件库新增件', () => {
  test('наши компоненты набора сразу видны и можно начать размещение', async ({ page }) => {
    await fresh(page);
    for (const id of ['esp32_v2362', 'oled_096_iic_v30', 'led_5mm_kit', 'tactile_button_kit']) {
      await expect(page.getByTestId(`lib-${id}`)).toBeVisible();
    }

    await page.getByTestId('lib-esp32_v2362').click();
    await expect(page.getByTestId('placing-hint')).toContainText('ESP32 V2362');
  });

  test('сложенные детали доступны через More / поиск; превью kit OLED работает', async ({ page }) => {
    await fresh(page);
    await expect(page.getByTestId('lib-ttp224_module')).toHaveCount(0);
    await page.getByTestId('lib-more-input').click();
    await expect(page.getByTestId('lib-ttp224_module')).toBeVisible();
    await page.getByTestId('lib-ttp224_module').hover();
    const card = page.getByTestId('model-detail-card');
    await expect(card).toBeVisible();
    await expect(card.getByTestId('model-preview-front')).toBeVisible();
    await expect(card.getByTestId('model-preview-back')).toBeVisible();
    await expect(card.locator('.model-preview svg')).toHaveCount(2);

    await page.getByTestId('library-search').fill('encoder_ky040');
    await page.getByTestId('lib-encoder_ky040').hover();
    await expect(card.getByTestId('model-preview-front')).toBeVisible();
    await expect(card.getByTestId('model-preview-back')).toHaveCount(0);
    await expect(card.locator('.model-preview svg')).toHaveCount(1);
  });

  test('元件详情卡能生成预览（说明几何数据完整）', async ({ page }) => {
    await fresh(page);
    await page.getByTestId('lib-oled_096_iic_v30').hover();
    const card = page.getByTestId('model-detail-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('oled_096_iic_v30@1');
    await expect(card.locator('svg')).toBeVisible();
  });
});

/**
 * 拼装面包板：用目录里可拼接的中间接线板 + 电源条拼出大板（不是新造定义）。
 * 断言的是"真的拼上了"——块数、尺寸、规则无 error，而不是只看弹窗里的字。
 */
test.describe('拼装面包板', () => {
  test('按块数拼出来：中间段不带电源，电源条拼在上下两侧', async ({ page }) => {
    await fresh(page);
    await page.getByTestId('splice-board-open').click();
    await page.getByTestId('splice-across').selectOption('2');
    await page.getByTestId('splice-down').selectOption('1');
    await expect(page.getByTestId('splice-board-card')).toContainText('60 列 × 10 行');
    await page.getByTestId('splice-create').click();
    await expect(page.getByTestId('toast-success')).toBeVisible();

    const design = await page.evaluate(() => (window as unknown as { __bbs: { getDesign: () => { boards: { model: string }[]; embedded_catalog?: unknown } } }).__bbs.getDesign());
    // 2 块不带电源轨的中间接线板 + 每列上下各一条电源条
    expect(design.boards.map((b) => b.model)).toEqual([
      'breadboard_400_terminal@1',
      'breadboard_400_terminal@1',
      'breadboard_power_strip_25@1',
      'breadboard_power_strip_25@1',
      'breadboard_power_strip_25@1',
      'breadboard_power_strip_25@1'
    ]);
    // 用的是内置件，不该往设计里塞新定义
    expect(design.embedded_catalog).toBeUndefined();
    expect((await analysis(page)).summary.error).toBe(0);
  });

  test('纵向拼两排：中间不留电源，只有最上和最下是电源条', async ({ page }) => {
    await fresh(page);
    await page.getByTestId('splice-board-open').click();
    await page.getByTestId('splice-across').selectOption('1');
    await page.getByTestId('splice-down').selectOption('2');
    await expect(page.getByTestId('splice-board-card')).toContainText('30 列 × 20 行');
    await page.getByTestId('splice-create').click();
    await expect(page.getByTestId('toast-success')).toBeVisible();

    const models = await page.evaluate(() => (window as unknown as { __bbs: { getDesign: () => { boards: { model: string }[] } } }).__bbs.getDesign().boards.map((b) => b.model));
    expect(models).toEqual(['breadboard_400_terminal@1', 'breadboard_400_terminal@1', 'breadboard_power_strip_25@1', 'breadboard_power_strip_25@1']);
    expect((await analysis(page)).summary.error).toBe(0);
  });
});

/**
 * issue #32：元件库不再靠硬编码白名单裁剪目录。定义里的 `featured` 决定默认视图，
 * 其余内置型号折叠进各类目的「更多内置型号」，搜索覆盖整个目录，添加流程完全一样。
 */
test.describe('元件库装下整个目录', () => {
  test('默认视图只列精选型号，其余按类目折叠而不是消失', async ({ page }) => {
    await fresh(page);
    // 逐个点名：精选的必须直接可见，折叠的必须不在 DOM 里。数量对不上会先在这里暴露成具体型号，
    // 而不是一个没有上下文的 count 差异。
    await expect(page.locator('.library-list .lib-item')).toHaveCount(FEATURED.length);
    for (const id of FEATURED) await expect(page.getByTestId(`lib-${id}`), `${id} 是精选型号，应当直接可见`).toBeVisible();
    for (const id of FOLDED) await expect(page.getByTestId(`lib-${id}`), `${id} 不是精选型号，应当默认折叠`).toHaveCount(0);

    // 每个有折叠型号的类目都留了入口，所有入口报的数量加起来 = 目录里非精选的总数。
    // 不逐个写死数量：目录扩容（#30/#31）不该改这个测试。
    const labels = await page.locator('.lib-more').allTextContents();
    const declared = labels.reduce((sum, text) => sum + Number(/\((\d+)\)/.exec(text)?.[1] ?? 0), 0);
    expect(declared, `fold entries: ${labels.join(' | ')}`).toBe(FOLDED.length);
    expect(labels.length).toBeGreaterThan(0);
    await expect(page.getByTestId('lib-more-sensor')).toBeVisible();
  });

  test('搜索覆盖整个目录：示例型号与每一个折叠型号都能直接命中', async ({ page }) => {
    await fresh(page);
    for (const id of EXAMPLE_MODELS) {
      await page.getByTestId('library-search').fill(id);
      await expect(page.getByTestId(`lib-${id}`), `example model ${id} must be searchable`).toBeVisible();
    }
    for (const id of FOLDED) {
      await page.getByTestId('library-search').fill(id);
      await expect(page.getByTestId(`lib-${id}`), `folded ${id} must still be searchable`).toBeVisible();
    }

    await expect(page.getByTestId('library-search-note')).toContainText(`Searching all ${CATALOG.length} built-in models`);
    await expect(page.getByTestId('library-search-note')).toContainText(`including ${FOLDED.length} collapsed by default`);

    await page.getByTestId('library-search').fill('xiao');
    await expect(page.getByTestId('lib-esp32_v2362')).toHaveCount(0);

    await page.getByTestId('library-search').fill('no_such_part');
    await expect(page.getByTestId('library-empty')).toBeVisible();
  });

  test('展开类目 → 添加被折叠的型号：落孔成功、校验无 error、带状态徽标', async ({ page }) => {
    await fresh(page);
    await addFromLibrary(page, 'breadboard_400');
    await expect(page.getByTestId('lib-oled_0_96_i2c')).toHaveCount(0);

    await page.getByTestId('lib-more-display').click();
    await page.getByTestId('lib-oled_0_96_i2c').click();
    await clickHole(page, 'bb_1.j9');

    const d = await design(page);
    expect(d.components).toHaveLength(1);
    expect(d.components[0]!.placement.kind).toBe('board');
    expect(d.components[0]!.placement.anchor_hole).toBe('j9');
    expect((await analysis(page)).summary.error).toBe(0);

    await expect(page.getByTestId('lib-status-oled_0_96_i2c')).toHaveText('Geom approx · Elec approx');
    await expect(page.getByTestId('lib-status-esp32_v2362')).toBeVisible();
  });

  test('展开状态在会话内保持（切换页签回来还在），刷新后回到默认折叠', async ({ page }) => {
    await fresh(page);
    // 用传感器类目做样本：它整个类目都是折叠项，不会因为某个型号被提升为精选而失去折叠入口。
    await page.getByTestId('lib-more-sensor').click();
    await expect(page.getByTestId('lib-sht41_breakout')).toBeVisible();

    await page.getByTestId('tab-selected').click();
    await expect(page.getByTestId('lib-sht41_breakout')).toHaveCount(0);
    await page.getByTestId('tab-library').click();
    await expect(page.getByTestId('lib-sht41_breakout')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('lib-more-sensor')).toBeVisible();
    await expect(page.getByTestId('lib-sht41_breakout')).toHaveCount(0);
  });
});

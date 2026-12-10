# LuminaHome 灵境智居 — Design System (Stitch Approved v2)

## 1. Aesthetic Direction
- **Reference:** Apple Home × Modern Architectural Interior Maquette × Minimalist Home Assistant 3D Floorplan.
- **Core Principles:**
  - Zero dark-cyberpunk neon clichés, zero badge spam, zero developer debug telemetry (`FPS`, `frameloop`, `deviceId`, `v12`, raw `X/Y/Z` boxes) exposed on the primary control UI.
  - **Day Mode (Default):** Warm stone alabaster `#F5F5F2` canvas, pure white `#FFFFFF` `16px` rounded cards with soft natural diffused shadows (`0 8px 28px rgba(15, 23, 42, 0.045)`), deep charcoal `#1E242B` primary text, `#64748B` secondary text.
  - **Night Mode:** Soft deep slate-charcoal `#12161D` canvas (never pure `#000`), `#1B212C` elevated surface cards separated by subtle luminance and ambient shadow.
  - **Restrained Semantic Accents:** Off states remain neutral gray; active light uses warm amber `#E59A3C`, active climate uses mist blue `#3B82F6`, sync indicator uses `#10B981`.

## 2. Layout Architecture (1366×768+ Desktop)
1. **Top Bar (52px):** Brand + `查看与控制 / 编辑平面图` segmented switch | Center `回家 / 离家 / 睡眠` scene capsule | Right `● 已同步` + Day/Night toggle + User avatar (tucking away the developer PoC drawer).
2. **Left Card (~244px):** `全屋设备` + `+` add & `⋯` more menu (housing JSON/CSV IO & category filter), soft search input, horizontal room tabs (`全部 / 客厅 / 主卧 / 书房`), breathing device rows.
3. **Center 3D Stage (55%–60%):** Seamless 3D architectural white-wall & warm-oak cutaway maquette, natural lamp glow, single minimal frosted callout on the selected item, bottom-center `2D / 3D | 重置视角 | − +` floating pill.
4. **Right Column (~324px):**
   - **Upper Card:** Large device title + primary toggle switch, wide pillowy `28px` range sliders (`onChangeCommitted`), soft manual-override countdown bar, grid-free 24h smooth cubic-bezier trend curve.
   - **Lower Card:** Single-line natural language command bar + single focused habit suggestion card (`采纳` / `忽略`) + secondary confirmation dialog for high-risk actions.

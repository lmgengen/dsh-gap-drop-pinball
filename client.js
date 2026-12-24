/* ============================================================================
 * dsh-gap-drop-pinball — client half
 *
 * "蓄力发射 → 重力下落 → 落入底部间隙"
 *
 * 物理内核沿用 dsh-nokia-pinball 的思路：重力 + 空气阻尼、圆 vs 线段与
 * 圆 vs 圆碰撞、按子步推进、位置修正后再按恢复系数反射速度。
 * 本插件只保留发射、下落与落缝，不实现计分、球数、翻板、缓冲器或靶子。
 *
 * 底部由 12 个等宽间隙组成；相邻间隙之间是直径 = 弹珠直径 / 10 的
 * 可碰撞圆。靠近顶部、比右侧发射轨道出口低 0.72d 处再放一排隔圆，并在上下
 * 边界排之间按等边三角点阵铺开 11 排、126 个可碰撞隔圆。所有尺寸都由
 * 同一个 BALL_D 推导，避免绘制、碰撞与标注漂移。
 * ========================================================================== */

window.__ModuleLoader__.load({
  id: "dsh-gap-drop-pinball",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;
    const { useState, useRef, useEffect } = React;

    const NS = "dsh-gap-drop-pinball";
    const W = 360;

    /* 分值、随机亮灯与初始显示。 */
    const INITIAL_TOTAL_SCORE = 99;
    const INITIAL_SCORE = 0;
    const INITIAL_BET = 0;
    const MAX_BET = 99;
    const START_FLASH_INTERVAL = 0.02;
    const START_FLASH_TOTAL = 1;
    const BET_HOLD_DELAY = 0.35;
    const BET_HOLD_INTERVAL = 0.13;
    const BET_HOLD_ACCEL = 0.82;
    const BET_HOLD_MIN_INTERVAL = 0.025;
    const MULTIPLIER_VALUES = [2, 4, 6, 8, 10];
    const MULTIPLIER_BOTTOM_COUNTS = [4, 3, 2, 1, 1];

    /* ---------------------------------------------------------- 物理常量 */

    const GRAVITY = 1050; /* px/s²，与 dsh-nokia-pinball 相同 */
    const MAX_SPEED = 1500;
    const SUBSTEPS = 12; /* 小隔圆很细，用更多子步避免穿透 */
    /* 参考版每个子步乘 0.9994（3 子步/帧）；这里换算成按秒衰减。 */
    const DRAG_PER_SECOND = Math.pow(0.9994, 180);
    const MAX_CHARGE_SECONDS = 1.15;
    const FULL_CHARGE_SECONDS = 1.1;
    /* 11 排布局把发射槽缩短了约 259 px；同步缩放初速度范围，避免 0% 档也
       直接飞过隔墙。仍保留“力度不足会回槽”的机制（低于约 31% 会回槽）。 */
    const LAUNCH_BASE_SPEED = 540;
    const LAUNCH_POWER_SPEED = 600;
    const WALL_E = 0.72;
    const PEG_E = 0.36;

    const TABLE_LEFT = 12;
    const TABLE_RIGHT = 310;
    const LANE_RIGHT = 348;
    const LANE_TOP_Y = 96;
    const LANE_EXIT_Y = LANE_TOP_Y; /* 右侧发射轨道出口：球从槽顶开口离开 */
    /* 右侧隔墙加厚后重新调校的右上反弹壁上端点；出口高度仍为 96。 */
    const DEFLECTOR_TOP_X = 307.6;
    const TOP_WALL_Y = 58; /* 顶部导流板/顶墙高度：由 44 下移到 58 后重新均衡 */

    /* 底部几何：12 个间隙 (1.5d) + 11 个隔圆 (0.1d) 恰好铺满主台面。
       隔圆位于相邻两缝之间，首尾两缝以左右边墙为界。 */
    const GAP_COUNT = 12;
    const GAP_WIDTH_RATIO = 1.5;
    const PEG_DIAMETER_RATIO = 0.1;
    const TABLE_WIDTH = TABLE_RIGHT - TABLE_LEFT;
    const BALL_D = TABLE_WIDTH / (
      GAP_COUNT * GAP_WIDTH_RATIO + (GAP_COUNT - 1) * PEG_DIAMETER_RATIO
    );
    const BALL_R = BALL_D / 2;
    const GAP_WIDTH = BALL_D * GAP_WIDTH_RATIO;
    const PEG_DIAMETER = BALL_D * PEG_DIAMETER_RATIO;
    const PEG_R = PEG_DIAMETER / 2;
    /* 上下两排之间的隔圆按等边三角点阵铺开：
       行内中心距 s=1.5d+0.1d=1.6d；相邻行水平错开 s/2，垂直距离 h=(√3/2)s。
       共 10 个行间隔，11 排；偶数排 11 个，奇数排 12 个。上排位于出口
       下方 TOP_PEG_OFFSET_RATIO·d（当前 0.72d）处，下排随排数减少而适应性上移。 */
    const PEG_PITCH = GAP_WIDTH + PEG_DIAMETER;
    const PEG_ROW_STEP = PEG_PITCH * Math.sqrt(3) / 2;
    const PEG_ROW_INTERVALS = 10;
    /* 档位均衡调校参数：上排距出口、隔墙厚度、隔墙端部倒角（X / Y 可分别调）。 */
    const TOP_PEG_OFFSET_RATIO = 0.72;
    const DIVIDER_THICKNESS_RATIO = 0.9;
    const DIVIDER_CHAMFER_X_RATIO = 0.35;
    const DIVIDER_CHAMFER_Y_RATIO = 0.35;
    /* 顶部左右两角以相同半径倒圆角；0 表示直角（上一版行为）。圆弧以线段近似，
       仍走同一套圆-线段碰撞。 */
    const TOP_CORNER_RADIUS = 16;
    const TOP_CORNER_ARC_STEPS = 10;
    /* 发射槽隔墙加厚为 0.9d：主台面右边界仍为 x=310，向发射槽一侧加厚。
       顶部两个角倒角 0.35d；弹珠在减窄后的发射槽正中发射。 */
    const DIVIDER_LEFT = TABLE_RIGHT;
    const DIVIDER_RIGHT = DIVIDER_LEFT + BALL_D * DIVIDER_THICKNESS_RATIO;
    const DIVIDER_CHAMFER_X = BALL_D * DIVIDER_CHAMFER_X_RATIO;
    const DIVIDER_CHAMFER_Y_SIZE = BALL_D * DIVIDER_CHAMFER_Y_RATIO;
    const DIVIDER_CHAMFER_Y = LANE_TOP_Y + DIVIDER_CHAMFER_Y_SIZE;
    const PLUNGE_X = (DIVIDER_RIGHT + LANE_RIGHT) / 2;
    const TOP_PEG_Y = LANE_EXIT_Y + BALL_D * TOP_PEG_OFFSET_RATIO; /* 上排隔圆中心线比出口低 0.72d */

    const GAPS = [];
    (function layoutGaps() {
      let cursor = TABLE_LEFT;
      for (let i = 0; i < GAP_COUNT; i++) {
        GAPS.push({
          index: i,
          x1: cursor,
          x2: cursor + GAP_WIDTH,
          cx: cursor + GAP_WIDTH / 2,
        });
        cursor += GAP_WIDTH;
        if (i < GAP_COUNT - 1) cursor += PEG_DIAMETER;
      }
    })();

    const PEG_Y = TOP_PEG_Y + PEG_ROW_INTERVALS * PEG_ROW_STEP;
    const DROP_Y = PEG_Y + PEG_R + BALL_R; /* 球顶越过下排隔圆底缘时算入缝，之后吸附到下方圆心 */
    const LANE_BOTTOM_Y = PEG_Y + 24;
    const PLUNGE_Y = PEG_Y - 13.2;
    const H = Math.ceil(LANE_BOTTOM_Y + 30);

    /* 底部 12 个间隙的引导框与其下方直径为 d 的圆形框体（仅显示，不参与碰撞）。 */
    const BOTTOM_GAP_GUIDE_INSET = 1.2;
    const BOTTOM_GAP_GUIDE_Y = PEG_Y + 3;
    const BOTTOM_GAP_GUIDE_HEIGHT = 44;
    const BOTTOM_GAP_RING_RADIUS = BALL_D / 2;
    const BOTTOM_GAP_RING_Y = BOTTOM_GAP_GUIDE_Y + BOTTOM_GAP_GUIDE_HEIGHT / 2 + BALL_D;
    /* 入缝后的吸附：球心越过 DROP_Y 后不再立即停球，而是用临界阻尼弹簧把它拉向
       该缝下方圆的圆心。a = K·(target−x) − C·v，取 K=ω²、C=2ω（ω=20/s）。 */
    const GAP_SEAT_SPRING = 400;
    const GAP_SEAT_DAMPING = 40;
    const GAP_SEAT_CAPTURE_DISTANCE = 0.4;
    const GAP_SEAT_CAPTURE_SPEED = 40;

    /* 棋盘顶部之外的四个圆角矩形框体（纯绘制，不参与碰撞）：上排左边“总分”、
       中间放大的“倍率”、右边“得分”，倍率框体下方是与左右同尺寸的“投注”。
       中间倍率框放大到足以容纳直径约 d 的小圆框；左右框体相应变窄并减为四位数字。 */
    const TOP_BOX_COUNT = 3;
    const TOP_BOX_GAP = 6;
    const BOARD_X_SPAN = LANE_RIGHT - TABLE_LEFT;
    const TOP_BOX_MIDDLE_WIDTH = 148 * 0.9;
    const TOP_BOX_WIDTH = (BOARD_X_SPAN - TOP_BOX_GAP * 2 - TOP_BOX_MIDDLE_WIDTH) / 2;
    const TOP_BOX_WIDTHS = [TOP_BOX_WIDTH, TOP_BOX_MIDDLE_WIDTH, TOP_BOX_WIDTH];
    const TOP_BOX_RADIUS = BALL_D / 2;
    const TOP_BOX_Y = 22;
    const TOP_BOX_XS = [
      TABLE_LEFT,
      TABLE_LEFT + TOP_BOX_WIDTH + TOP_BOX_GAP,
      LANE_RIGHT - TOP_BOX_WIDTH,
    ];
    /* 中间的倍率框体内嵌五个横向均布的小圆角矩形框体，圆框直径约 d。 */
    const TOP_BOX_INNER_COUNT = 5;
    const TOP_BOX_INNER_HEIGHT = 38;
    const TOP_BOX_INNER_GAP = 4;
    const TOP_BOX_INNER_INSET = 6;
    const TOP_BOX_INNER_RADIUS = TOP_BOX_RADIUS / 2;
    const TOP_BOX_INNER_WIDTH = (
      TOP_BOX_MIDDLE_WIDTH - 2 * TOP_BOX_INNER_INSET
      - (TOP_BOX_INNER_COUNT - 1) * TOP_BOX_INNER_GAP
    ) / TOP_BOX_INNER_COUNT;
    const TOP_BOX_MIDDLE_HEIGHT = TOP_BOX_INNER_HEIGHT + 2 * TOP_BOX_INNER_INSET;
    const TOP_BOX_SIDE_HEIGHT = TOP_BOX_MIDDLE_HEIGHT;
    const TOP_BOX_HEIGHT = TOP_BOX_SIDE_HEIGHT;
    const TOP_BOX_HEIGHTS = [TOP_BOX_SIDE_HEIGHT, TOP_BOX_MIDDLE_HEIGHT, TOP_BOX_SIDE_HEIGHT];
    const TOP_BOX_LOWER_GAP = 22;
    const TOP_BOX_INNER_Y = TOP_BOX_Y + TOP_BOX_INNER_INSET;
    const TOP_BOX_INNER_XS = Array.from(
      { length: TOP_BOX_INNER_COUNT },
      (_, i) => TOP_BOX_XS[1] + TOP_BOX_INNER_INSET + i * (TOP_BOX_INNER_WIDTH + TOP_BOX_INNER_GAP),
    );
    /* 每个小框内：上部的圆形框体，下部的数字标签（按顺序 2、4、6、8、10）。 */
    const TOP_BOX_BADGE_LABELS = MULTIPLIER_VALUES.map(String);
    const TOP_BOX_BADGE_RADIUS = BALL_D / 2;
    const TOP_BOX_BADGE_Y = TOP_BOX_INNER_Y + 2.5 + TOP_BOX_BADGE_RADIUS;
    const TOP_BOX_LABEL_Y = TOP_BOX_INNER_Y + TOP_BOX_INNER_HEIGHT - 7;
    const TOP_BOX_BADGE_FONT_SIZE = 9 * 1.5;
    /* 左右液晶为四位、下方投注为两位；三者数字同尺寸，投注框宽度随两位数字收窄。 */
    const TOP_BOX_LCD_VALUES = [
      String(INITIAL_TOTAL_SCORE).padStart(4, "0"),
      String(INITIAL_SCORE).padStart(4, "0"),
      String(INITIAL_BET).padStart(2, "0"),
    ];
    const TOP_BOX_LCD_COUNTS = TOP_BOX_LCD_VALUES.map((value) => value.length);
    const TOP_BOX_LCD_GAP = 4;
    const TOP_BOX_LCD_WIDTH = (
      TOP_BOX_WIDTH - 2 * TOP_BOX_INNER_INSET - (TOP_BOX_LCD_COUNTS[0] - 1) * TOP_BOX_LCD_GAP
    ) / TOP_BOX_LCD_COUNTS[0];
    const TOP_BOX_LCD_WIDTHS = [TOP_BOX_LCD_WIDTH, TOP_BOX_LCD_WIDTH, TOP_BOX_LCD_WIDTH];
    const TOP_BOX_LOWER_WIDTH = (
      TOP_BOX_LCD_COUNTS[2] * TOP_BOX_LCD_WIDTH
      + (TOP_BOX_LCD_COUNTS[2] - 1) * TOP_BOX_LCD_GAP
      + 2 * TOP_BOX_INNER_INSET
    );
    const TOP_BOX_LOWER_X = TOP_BOX_XS[1] + (TOP_BOX_MIDDLE_WIDTH - TOP_BOX_LOWER_WIDTH) / 2;
    const TOP_BOX_LOWER_Y = TOP_BOX_Y + TOP_BOX_MIDDLE_HEIGHT + TOP_BOX_LOWER_GAP;
    const TOP_BOX_CAPTION_FONT_SIZE = 12;
    const TOP_BOX_CAPTION_GAP = 10;
    const TOP_BOX_CAPTIONS = ["总分", "倍率", "得分", "投注"];
    const TOP_BOX_CAPTION_XS = [
      TOP_BOX_XS[0] + TOP_BOX_WIDTH / 2,
      TOP_BOX_XS[1] + TOP_BOX_MIDDLE_WIDTH / 2,
      TOP_BOX_XS[2] + TOP_BOX_WIDTH / 2,
      TOP_BOX_LOWER_X + TOP_BOX_LOWER_WIDTH / 2,
    ];
    const TOP_BOX_CAPTION_YS = [
      TOP_BOX_Y - TOP_BOX_CAPTION_GAP,
      TOP_BOX_Y - TOP_BOX_CAPTION_GAP,
      TOP_BOX_Y - TOP_BOX_CAPTION_GAP,
      TOP_BOX_LOWER_Y - TOP_BOX_CAPTION_GAP,
    ];
    /* 棋盘顶部（顶墙描边上沿）到“投注”框底的距离，取与“投注”二字字底到框顶
       大致相同的视觉间隙：12px 字的中线锚点离框顶 10px，字底还占 6px，所以约 4px。 */
    const BOARD_TOP_GAP = TOP_BOX_CAPTION_GAP - TOP_BOX_CAPTION_FONT_SIZE / 2;
    /* 顶墙描边宽 7px；棋盘背景与网格从描边上沿起画，去掉已无文字的 38px 空白顶栏。 */
    const TOP_WALL_STROKE = 7;
    const TOP_WALL_HALF_STROKE = TOP_WALL_STROKE / 2;
    const BOARD_TOP_LOCAL = TOP_WALL_Y - TOP_WALL_HALF_STROKE;
    /* 展示层到棋盘顶部（顶墙描边上沿）为止，接着就是棋盘。 */
    const TOP_TRAY_H = TOP_BOX_LOWER_Y + TOP_BOX_SIDE_HEIGHT + BOARD_TOP_GAP;
    /* 物理局部坐标不变；绘制时整体下移，使局部 y=BOARD_TOP_LOCAL 对齐 TOP_TRAY_H。 */
    const BOARD_OFFSET_Y = TOP_TRAY_H - BOARD_TOP_LOCAL;
    const TOP_BOX_LCD_HEIGHT = TOP_BOX_SIDE_HEIGHT - 2 * TOP_BOX_INNER_INSET;
    const TOP_BOX_LCD_Y = TOP_BOX_Y + TOP_BOX_INNER_INSET;
    const TOP_BOX_LCD_LOWER_Y = TOP_BOX_LOWER_Y + TOP_BOX_INNER_INSET;
    const TOP_BOX_LCD_STARTS = [
      TOP_BOX_XS[0] + TOP_BOX_INNER_INSET,
      TOP_BOX_XS[2] + TOP_BOX_INNER_INSET,
      TOP_BOX_LOWER_X + TOP_BOX_INNER_INSET,
    ];
    const TOP_BOX_LCD_YS = [TOP_BOX_LCD_Y, TOP_BOX_LCD_Y, TOP_BOX_LCD_LOWER_Y];
    const TOP_BOX_LCD_SEGMENT_THICKNESSES = TOP_BOX_LCD_WIDTHS.map(
      (width) => Math.max(2.2, Math.min(width * 0.14, TOP_BOX_LCD_HEIGHT * 0.085)),
    );
    const VIEW_H = BOARD_OFFSET_Y + H;

    /* 等边三角点阵：奇数排 12 个隔圆（x 为上一排 12 个间隙的中心，含两端），
       偶数排 11 个隔圆（x 与上下边界排一致）。相邻三圆中心组成等边三角形。
       TOP_PEGS / PEGS 仍是首尾两排；全部为 126 个隔圆。 */
    const PEG_ROWS = [];
    let pegSerial = 0;
    for (let rowIndex = 0; rowIndex <= PEG_ROW_INTERVALS; rowIndex++) {
      const y = TOP_PEG_Y + rowIndex * PEG_ROW_STEP;
      const shifted = rowIndex % 2 === 1;
      const row = [];
      if (shifted) {
        for (let i = 0; i < GAPS.length; i++) {
          row.push({
            index: i,
            rowIndex,
            row: rowIndex === PEG_ROW_INTERVALS ? "bottom" : "odd",
            x: GAPS[i].cx,
            y,
            r: PEG_R,
            flashIndex: pegSerial++,
          });
        }
      } else {
        for (let i = 0; i < GAPS.length - 1; i++) {
          row.push({
            index: i,
            rowIndex,
            row: rowIndex === 0 ? "top" : rowIndex === PEG_ROW_INTERVALS ? "bottom" : "even",
            x: (GAPS[i].x2 + GAPS[i + 1].x1) / 2,
            y,
            r: PEG_R,
            flashIndex: pegSerial++,
          });
        }
      }
      PEG_ROWS.push(row);
    }
    const TOP_PEGS = PEG_ROWS[0];
    const PEGS = PEG_ROWS[PEG_ROWS.length - 1];
    const ALL_PEGS = PEG_ROWS.flat();

    /* 最下排隔圆下方的隔板：厚度 = 隔圆半径 PEG_R，端部（下端面）到隔圆圆心的
       距离 = 一倍隔圆直径 PEG_DIAMETER。隔板从隔圆底缘起向下露出半个隔圆直径，
       位于每个最下排隔圆正下方。碰撞用矩形三边（左、下端面、右）的线段；顶边
       与隔圆底缘相切，完全落在隔圆对弹珠的碰撞覆盖里，不必另加；厚度的一半
       用于左右两条侧边。 */
    const BOTTOM_PLATE_THICKNESS = PEG_R;
    const BOTTOM_PLATE_HALF = BOTTOM_PLATE_THICKNESS / 2;
    const BOTTOM_PLATE_TOP_Y = PEG_Y + PEG_R;
    const BOTTOM_PLATE_TIP_Y = PEG_Y + PEG_DIAMETER;
    const BOTTOM_PLATE_SEGMENTS = [];
    for (let i = 0; i < PEGS.length; i++) {
      const px = PEGS[i].x;
      BOTTOM_PLATE_SEGMENTS.push(
        [px - BOTTOM_PLATE_HALF, BOTTOM_PLATE_TOP_Y, px - BOTTOM_PLATE_HALF, BOTTOM_PLATE_TIP_Y, WALL_E],
        [px - BOTTOM_PLATE_HALF, BOTTOM_PLATE_TIP_Y, px + BOTTOM_PLATE_HALF, BOTTOM_PLATE_TIP_Y, WALL_E],
        [px + BOTTOM_PLATE_HALF, BOTTOM_PLATE_TIP_Y, px + BOTTOM_PLATE_HALF, BOTTOM_PLATE_TOP_Y, WALL_E],
      );
    }

    /* 顶部圆角：角点 P 的两条邻边方向单位向量 u、v 所成的内角处作半径 radius
       的圆角，返回两切点 t1 / t2 及用 arcSteps 段折线近似的圆弧段。radius=0
       时两切点都在角点上、没有圆弧段，即上一版的直角墙。 */
    function roundCorner(px, py, ux, uy, vx, vy, radius, arcSteps) {
      const dot = Math.max(-1, Math.min(1, ux * vx + uy * vy));
      const theta = Math.acos(dot);
      if (!(radius > 1e-9) || theta < 1e-6 || theta > Math.PI - 1e-6) {
        return { t1: [px, py], t2: [px, py], segments: [] };
      }
      const tangent = radius / Math.tan(theta / 2);
      const bisX = ux + vx;
      const bisY = uy + vy;
      const bisLen = Math.hypot(bisX, bisY) || 1;
      const centerX = px + (bisX / bisLen) * radius / Math.sin(theta / 2);
      const centerY = py + (bisY / bisLen) * radius / Math.sin(theta / 2);
      const t1 = [px + ux * tangent, py + uy * tangent];
      const t2 = [px + vx * tangent, py + vy * tangent];
      const a1 = Math.atan2(t1[1] - centerY, t1[0] - centerX);
      let sweep = Math.atan2(t2[1] - centerY, t2[0] - centerX) - a1;
      while (sweep > Math.PI) sweep -= Math.PI * 2;
      while (sweep < -Math.PI) sweep += Math.PI * 2;
      const segments = [];
      const n = Math.max(1, Math.round(arcSteps));
      let fromX = t1[0];
      let fromY = t1[1];
      for (let i = 1; i <= n; i++) {
        const a = a1 + (sweep * i) / n;
        const toX = centerX + Math.cos(a) * radius;
        const toY = centerY + Math.sin(a) * radius;
        segments.push([fromX, fromY, toX, toY, WALL_E]);
        fromX = toX;
        fromY = toY;
      }
      return { t1, t2, segments };
    }

    const DEFLECTOR_LENGTH = Math.hypot(
      LANE_RIGHT - DEFLECTOR_TOP_X,
      LANE_EXIT_Y - TOP_WALL_Y,
    );
    const TOP_LEFT_ARC = roundCorner(
      TABLE_LEFT, TOP_WALL_Y, 0, 1, 1, 0,
      TOP_CORNER_RADIUS, TOP_CORNER_ARC_STEPS,
    );
    const TOP_RIGHT_ARC = roundCorner(
      DEFLECTOR_TOP_X, TOP_WALL_Y, -1, 0,
      (LANE_RIGHT - DEFLECTOR_TOP_X) / DEFLECTOR_LENGTH,
      (LANE_EXIT_Y - TOP_WALL_Y) / DEFLECTOR_LENGTH,
      TOP_CORNER_RADIUS, TOP_CORNER_ARC_STEPS,
    );

    /* 参考版的墙线与发射槽：去掉弹片、弹射胶、缓冲器、靶子、滚道，
       只留下顶部导流板、左右边墙、发射槽隔墙与槽外墙。前四条是直墙，
       其后是左右两个圆角的近似线段（直角时为空）。 */
    const WALLS = [
      [TOP_LEFT_ARC.t2[0], TOP_WALL_Y, TOP_RIGHT_ARC.t1[0], TOP_WALL_Y, WALL_E],
      [TOP_RIGHT_ARC.t2[0], TOP_RIGHT_ARC.t2[1], LANE_RIGHT, LANE_EXIT_Y, WALL_E],
      [LANE_RIGHT, LANE_EXIT_Y, LANE_RIGHT, LANE_BOTTOM_Y, WALL_E],
      [TABLE_LEFT, TOP_LEFT_ARC.t1[1], TABLE_LEFT, LANE_BOTTOM_Y, WALL_E],
      ...TOP_LEFT_ARC.segments,
      ...TOP_RIGHT_ARC.segments,
    ];

    /* 加厚隔墙的实际碰撞边界：左侧面、左倒角、平顶、右倒角、右侧面。 */
    const DIVIDER_SEGMENTS = [
      [DIVIDER_LEFT, DIVIDER_CHAMFER_Y, DIVIDER_LEFT, LANE_BOTTOM_Y, WALL_E],
      [DIVIDER_LEFT, DIVIDER_CHAMFER_Y, DIVIDER_LEFT + DIVIDER_CHAMFER_X, LANE_TOP_Y, WALL_E],
      [DIVIDER_LEFT + DIVIDER_CHAMFER_X, LANE_TOP_Y, DIVIDER_RIGHT - DIVIDER_CHAMFER_X, LANE_TOP_Y, WALL_E],
      [DIVIDER_RIGHT - DIVIDER_CHAMFER_X, LANE_TOP_Y, DIVIDER_RIGHT, DIVIDER_CHAMFER_Y, WALL_E],
      [DIVIDER_RIGHT, DIVIDER_CHAMFER_Y, DIVIDER_RIGHT, LANE_BOTTOM_Y, WALL_E],
    ];

    /* 霓虹风 Neon（game-art-guide 第 3 套）：深底 #0a0a14、主色 #00e5ff、
       强调色 #ff2d95、危险色 #ff1744、文字色 #e0f7fa。
       其余色值只是这五个主色相的透明度 / 明度派生；全部集中在这里，仅用于
       绘制层，不参与任何物理或计分逻辑。 */
    const NEON = {
      bg: "#0a0a14",
      main: "#00e5ff",
      accent: "#ff2d95",
      danger: "#ff1744",
      text: "#e0f7fa",
    };
    const COLORS = {
      bg: NEON.bg,
      grid: "rgba(0,229,255,.10)",
      gridMajor: "rgba(0,229,255,.22)",
      scanline: "rgba(224,247,250,.028)",
      trayCyan: "rgba(0,229,255,.13)",
      trayPink: "rgba(255,45,149,.12)",
      auraCyan: "rgba(0,229,255,.15)",
      auraCyanMid: "rgba(0,229,255,.055)",
      auraCyanZero: "rgba(0,229,255,0)",
      auraPink: "rgba(255,45,149,.14)",
      auraPinkMid: "rgba(255,45,149,.045)",
      auraPinkZero: "rgba(255,45,149,0)",
      frameFill: "rgba(11,13,30,.86)",
      frameStroke: "#00e5ff",
      frameGlow: "rgba(0,229,255,.72)",
      accentFrame: "#ff2d95",
      accentGlow: "rgba(255,45,149,.76)",
      innerFill: "rgba(0,229,255,.055)",
      innerStroke: "rgba(0,229,255,.44)",
      innerStrokeSoft: "rgba(0,229,255,.26)",
      main: NEON.main,
      mainFaint: "rgba(0,229,255,.095)",
      mainGlow: "rgba(0,229,255,.68)",
      text: NEON.text,
      textDim: "rgba(224,247,250,.62)",
      accent: NEON.accent,
      accentFaint: "rgba(255,45,149,.16)",
      accentSoft: "rgba(255,45,149,.30)",
      danger: NEON.danger,
      dangerGlow: "rgba(255,23,68,.70)",
      wallBody: "rgba(0,229,255,.25)",
      dividerFill: "rgba(0,229,255,.16)",
      dividerGlint: "rgba(224,247,250,.46)",
      plate: "rgba(0,229,255,.58)",
      gap: "rgba(0,229,255,.05)",
      gapLine: "rgba(0,229,255,.32)",
      ringIdleFill: "rgba(0,229,255,.04)",
      ringIdleStroke: "rgba(0,229,255,.62)",
      ringIdleHalo: "rgba(0,229,255,.085)",
      badgeOff: "rgba(0,229,255,.035)",
      ringLit: NEON.accent,
      peg: NEON.main,
      pegHalo: "rgba(0,229,255,.20)",
      pegHaloSoft: "rgba(0,229,255,.075)",
      chargeBack: "rgba(6,8,24,.92)",
      ball: "#ffffff",
      ballTint: NEON.text,
      ballEdge: NEON.main,
      ballHalo: "rgba(0,229,255,.23)",
      ballHaloSoft: "rgba(0,229,255,.085)",
      ballGlow: "rgba(0,229,255,.72)",
      dark: "rgba(8,8,22,.92)",
      lcdCyanOff: "rgba(0,229,255,.10)",
      lcdPinkOff: "rgba(255,45,149,.12)",
    };

    /* ------------------------------------------------------------ 状态 */

    function createGame() {
      return {
        phase: "ready", /* ready | flying | dropped */
        ball: null,
        plunger: { held: false, charge: 0 },
        dropGap: -1,
        dropX: 0,
        /* 已进入的最下方缝（-1 未入缝）；入缝后球继续运动并吸附到下方圆圆心。 */
        seatGap: -1,
        pegFlash: new Array(ALL_PEGS.length).fill(0),
        msg: "",
        msgT: 0,
        tick: 0,
        totalScore: INITIAL_TOTAL_SCORE,
        score: INITIAL_SCORE,
        bet: INITIAL_BET,
        betTouched: false,
        /* 当前投注额是否已从总分扣除；新的一轮开始后仅延续的旧投注尚未付款。 */
        betPaid: false,
        gameOver: false,
        litMultiplier: -1,
        bottomLit: new Array(GAP_COUNT).fill(false),
        startRunning: false,
        startElapsed: 0,
        startInterval: 0,
        rng: Math.random,
        betHold: { active: false, nextAt: 0, interval: BET_HOLD_INTERVAL },
      };
    }

    function resetRound(s, msg, keepHeld) {
      s.phase = "ready";
      s.ball = null;
      s.plunger.held = !!keepHeld;
      s.plunger.charge = 0;
      s.dropGap = -1;
      s.dropX = 0;
      s.seatGap = -1;
      s.pegFlash.fill(0);
      s.msg = msg || "";
      s.msgT = msg ? 2.4 : 0;
    }

    function resetGame(s) {
      resetRound(s, "", false);
      s.totalScore = INITIAL_TOTAL_SCORE;
      s.score = INITIAL_SCORE;
      s.bet = INITIAL_BET;
      s.betTouched = false;
      s.betPaid = false;
      s.gameOver = false;
      s.litMultiplier = -1;
      s.bottomLit = new Array(GAP_COUNT).fill(false);
      s.startRunning = false;
      s.startElapsed = 0;
      s.startInterval = 0;
      s.rng = Math.random;
      s.betHold = { active: false, nextAt: 0, interval: BET_HOLD_INTERVAL };
    }

    function randomIndex(count, rand) {
      if (count <= 0) return -1;
      return Math.max(0, Math.min(count - 1, Math.floor(rand() * count)));
    }

    function canStartRound(s) {
      if (!s) return false;
      if (s.phase === "dropped") return (s.totalScore + s.score) > 0;
      if (s.phase !== "ready" || s.litMultiplier >= 0) return false;
      return s.totalScore > 0;
    }

    function canBet(s) {
      return !!(s && s.phase === "ready" && s.litMultiplier >= 0 && s.totalScore > 0
        && (!s.betTouched || s.bet < MAX_BET));
    }

    function canLaunch(s) {
      return !!(s && s.phase === "ready" && s.litMultiplier >= 0 && s.bet > 0
        && (s.betPaid || s.totalScore >= s.bet));
    }

    function startLights(s, rng) {
      if (!canStartRound(s)) return false;
      if (s.phase === "dropped") {
        s.totalScore += s.score || 0;
        s.score = 0;
        resetRound(s, "", false);
      }
      if (typeof rng === "function") s.rng = rng;
      if (typeof s.rng !== "function") s.rng = Math.random;
      s.startRunning = true;
      s.startElapsed = 0;
      s.startInterval = 0;
      s.litMultiplier = randomIndex(MULTIPLIER_VALUES.length, s.rng);
      s.bottomLit = new Array(GAP_COUNT).fill(false);
      s.betTouched = false;
      /* 新的一轮继续沿用旧投注，但那一份投注还没有从总分里扣除。 */
      s.betPaid = false;
      return true;
    }

    function finishStart(s) {
      s.startElapsed = START_FLASH_TOTAL;
      s.startRunning = false;
      const count = MULTIPLIER_BOTTOM_COUNTS[s.litMultiplier] || 0;
      const pool = Array.from({ length: GAP_COUNT }, (_, i) => i);
      const lit = new Array(GAP_COUNT).fill(false);
      for (let k = 0; k < count; k++) {
        const pick = randomIndex(pool.length, s.rng);
        lit[pool[pick]] = true;
        pool.splice(pick, 1);
      }
      s.bottomLit = lit;
    }

    function stepStart(s, D) {
      if (!s.startRunning) return;
      s.startElapsed += D;
      if (s.startElapsed >= START_FLASH_TOTAL) {
        finishStart(s);
        return;
      }
      const interval = Math.floor(s.startElapsed / START_FLASH_INTERVAL);
      if (interval !== s.startInterval) {
        s.startInterval = interval;
        s.litMultiplier = randomIndex(MULTIPLIER_VALUES.length, s.rng);
      }
    }

    function placeBet(s, count) {
      if (!s || !(s.totalScore > 0)) return 0;
      const n = Math.max(0, Math.min(count == null ? 1 : count, s.totalScore, MAX_BET - s.bet));
      if (n <= 0) return 0;
      s.totalScore -= n;
      s.bet += n;
      s.betPaid = true;
      return n;
    }

    function stakeBet(s, count) {
      if (!canBet(s)) return 0;
      if (!s.betTouched) {
        /* 如果延续的投注已在本轮蓄力时从总分扣除，按投注时先退还，再按原
           规则清零并重新下注，避免已付投注被清零吞掉。 */
        if (s.betPaid) s.totalScore += s.bet;
        s.bet = 0;
        s.betTouched = true;
      }
      return placeBet(s, count == null ? 1 : count);
    }

    function beginBetHold(s) {
      if (!canBet(s)) return false;
      if (stakeBet(s, 1) !== 1) return false;
      s.betHold.active = true;
      s.betHold.interval = BET_HOLD_INTERVAL;
      s.betHold.nextAt = s.tick + BET_HOLD_DELAY;
      return true;
    }

    function endBetHold(s) {
      if (s && s.betHold) s.betHold.active = false;
    }

    function stepBetHold(s) {
      if (!s.betHold || !s.betHold.active) return;
      while (s.totalScore > 0 && s.bet < MAX_BET && s.tick >= s.betHold.nextAt) {
        placeBet(s, 1);
        s.betHold.interval = Math.max(BET_HOLD_MIN_INTERVAL, s.betHold.interval * BET_HOLD_ACCEL);
        s.betHold.nextAt += s.betHold.interval;
      }
      if (s.totalScore <= 0 || s.bet >= MAX_BET) s.betHold.active = false;
    }

    function armPlunger(s) {
      if (s.phase === "dropped") {
        resetRound(s, "", true);
        return true;
      }
      if (s.phase !== "ready") return false;
      if (!payBetForCharge(s)) return false;
      s.plunger.held = true;
      return true;
    }

    /* 按下蓄力键时扣款：仅当本轮投注尚未支付（即没有按过投注键）时，
       把延续的投注额一次性从总分扣除。投注键每次加注时已在 placeBet 中扣过款，
       betPaid=true 后不会在蓄力时重复扣除；取消蓄力或力度不足回槽后重试也不重复扣。 */
    function payBetForCharge(s) {
      if (s.betPaid || s.bet <= 0) return true;
      if (s.totalScore < s.bet) return false;
      s.totalScore -= s.bet;
      s.betPaid = true;
      return true;
    }

    function cancelCharge(s, msg) {
      if (!s.plunger.held) return;
      s.plunger.held = false;
      s.plunger.charge = 0;
      s.msg = msg || "蓄力已取消";
      s.msgT = 1.6;
    }

    function launchBall(s, power) {
      if (s.phase !== "ready" || s.ball) return false;
      const p = Math.max(0, Math.min(1, power));
      if (!Number.isFinite(p)) return false;
      s.ball = {
        x: PLUNGE_X,
        y: PLUNGE_Y,
        vx: 0,
        vy: -(LAUNCH_BASE_SPEED + LAUNCH_POWER_SPEED * p),
        r: BALL_R,
      };
      s.phase = "flying";
      s.plunger.held = false;
      s.plunger.charge = 0;
      s.dropGap = -1;
      s.dropX = 0;
      s.seatGap = -1;
      s.msg = "";
      s.msgT = 0;
      endBetHold(s);
      return true;
    }

    function releasePlunger(s) {
      if (!s.plunger.held) return false;
      s.plunger.held = false;
      const power = Math.min(1, s.plunger.charge / FULL_CHARGE_SECONDS);
      const launched = launchBall(s, power);
      if (!launched) s.plunger.charge = 0;
      return launched;
    }

    function gapAtX(x) {
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < GAPS.length; i++) {
        const g = GAPS[i];
        if (x >= g.x1 && x <= g.x2) return i;
        const d = Math.abs(x - g.cx);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    }

    function finishDrop(s, b) {
      const gi = gapAtX(b.x);
      const hitLitGap = !!(s.bottomLit && s.bottomLit[gi]);
      const multiplierValue = s.litMultiplier >= 0 ? MULTIPLIER_VALUES[s.litMultiplier] : 0;
      s.score = hitLitGap ? s.bet * multiplierValue : 0;
      s.gameOver = s.totalScore === 0 && s.score === 0;
      s.phase = "dropped";
      s.dropGap = gi;
      s.dropX = b.x;
      s.seatGap = -1;
      s.ball = { x: b.x, y: b.y, vx: 0, vy: 0, r: b.r };
      s.plunger.held = false;
      s.plunger.charge = 0;
      s.msg = "";
      s.msgT = 0;
    }

    /* -------------------------------------------------------- 碰撞内核 */

    function closestOnSegment(px, py, x1, y1, x2, y2) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const l2 = dx * dx + dy * dy;
      let t = l2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      return { x: x1 + t * dx, y: y1 + t * dy };
    }

    /* 圆 vs 线段；沿用参考版：先推出，再按法向相对速度反射。 */
    function collideSegment(b, x1, y1, x2, y2, e, kick, sv) {
      const c = closestOnSegment(b.x, b.y, x1, y1, x2, y2);
      let dx = b.x - c.x;
      let dy = b.y - c.y;
      let d = Math.sqrt(dx * dx + dy * dy);
      if (d >= b.r) return null;
      if (d < 0.0001) {
        const sx = x2 - x1;
        const sy = y2 - y1;
        const sl = Math.sqrt(sx * sx + sy * sy) || 1;
        dx = -sy / sl;
        dy = sx / sl;
        d = 0.0001;
      }
      const nx = dx / d;
      const ny = dy / d;
      b.x = c.x + nx * (b.r + 0.25);
      b.y = c.y + ny * (b.r + 0.25);

      let ux = b.vx - (sv ? sv.x : 0);
      let uy = b.vy - (sv ? sv.y : 0);
      const un = ux * nx + uy * ny;
      if (un < 0) {
        const j = -(1 + e) * un;
        ux += j * nx;
        uy += j * ny;
        b.vx = ux + (sv ? sv.x : 0);
        b.vy = uy + (sv ? sv.y : 0);
      }
      if (kick) {
        b.vx += nx * kick;
        b.vy += ny * kick;
      }
      return { nx, ny };
    }

    /* 圆 vs 圆，返回从被撞圆指向球的单位法线。 */
    function collideCircle(b, c, e, kick) {
      let dx = b.x - c.x;
      let dy = b.y - c.y;
      const rr = b.r + c.r;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rr * rr) return null;
      let d = Math.sqrt(d2);
      if (d < 0.0001) {
        dx = 0;
        dy = -1;
        d = 0.0001;
      }
      const nx = dx / d;
      const ny = dy / d;
      b.x = c.x + nx * (rr + 0.25);
      b.y = c.y + ny * (rr + 0.25);
      const vn = b.vx * nx + b.vy * ny;
      if (vn < 0) {
        const j = -(1 + e) * vn;
        b.vx += j * nx;
        b.vy += j * ny;
      }
      if (kick) {
        b.vx += nx * kick;
        b.vy += ny * kick;
      }
      return { nx, ny };
    }

    function clampSpeed(b) {
      const sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (sp > MAX_SPEED) {
        const k = MAX_SPEED / sp;
        b.vx *= k;
        b.vy *= k;
      }
    }

    /* 直径 0.1d 的圆理论上是不稳定平衡；给正落在圆顶、切向速度几乎为 0
       的球一个极小的切向扰动，防止它数值上永远停在圆顶。
       奇数排最左/最右的隔圆离边墙只有 0.75d，球无法从墙与圆之间通过；若球
       落入这个贴墙口袋，给一个向台面内侧的切向微扰，让它绕过圆顶而不是
       在口袋上方反复弹跳。 */
    function toppleFromPeg(b, peg, hit) {
      const edgeLeft = peg.x < TABLE_LEFT + 3 * BALL_R;
      const edgeRight = peg.x > TABLE_RIGHT - 3 * BALL_R;
      const wallSide = (edgeLeft && b.x < peg.x) || (edgeRight && b.x > peg.x);
      if (wallSide) {
        const inward = edgeLeft ? 1 : -1;
        b.vx += inward * (-hit.ny) * 60;
        b.vy += inward * hit.nx * 60;
        return;
      }
      if (hit.ny > -0.92) return;
      const tangentSpeed = b.vx * (-hit.ny) + b.vy * hit.nx;
      if (Math.abs(tangentSpeed) >= 6) return;
      const dir = b.x >= peg.x ? 1 : -1;
      const nudge = 60;
      b.vx += dir * (-hit.ny) * nudge;
      b.vy += dir * hit.nx * nudge;
    }

    /* ---------------------------------------------------------- 物理步 */

    function step(s, dt) {
      const D = Math.max(0.0001, Math.min(0.05, dt));
      s.tick += D;
      stepStart(s, D);
      stepBetHold(s);

      /* 只允许在待发阶段蓄力；松手由 releasePlunger 触发发射。 */
      if (s.phase === "ready" && s.plunger.held) {
        s.plunger.charge = Math.min(MAX_CHARGE_SECONDS, s.plunger.charge + D);
      } else if (s.phase !== "ready") {
        s.plunger.held = false;
      }

      s.msgT = Math.max(0, s.msgT - D);
      if (s.msgT === 0 && s.msg) s.msg = "";
      for (let i = 0; i < s.pegFlash.length; i++) {
        s.pegFlash[i] = Math.max(0, s.pegFlash[i] - D);
      }

      if (s.phase !== "flying" || !s.ball) return;

      const b = s.ball;
      const sub = D / SUBSTEPS;
      const dragStep = Math.pow(DRAG_PER_SECOND, sub);

      for (let k = 0; k < SUBSTEPS; k++) {
        if (s.seatGap >= 0) {
          /* 已进入最下方缝：以临界阻尼弹簧吸附到该缝下方圆的圆心。 */
          const target = GAPS[s.seatGap];
          b.vx += ((target.cx - b.x) * GAP_SEAT_SPRING - b.vx * GAP_SEAT_DAMPING) * sub;
          b.vy += ((BOTTOM_GAP_RING_Y - b.y) * GAP_SEAT_SPRING - b.vy * GAP_SEAT_DAMPING) * sub;
        } else {
          b.vy += GRAVITY * sub;
        }
        b.vx *= dragStep;
        b.vy *= dragStep;
        clampSpeed(b);
        b.x += b.vx * sub;
        b.y += b.vy * sub;

        /* 固定墙 */
        for (let i = 0; i < WALLS.length; i++) {
          const w = WALLS[i];
          collideSegment(b, w[0], w[1], w[2], w[3], w[4], 0, null);
        }

        /* 加厚发射槽隔墙：两侧面 + 倒角顶 */
        for (let i = 0; i < DIVIDER_SEGMENTS.length; i++) {
          const w = DIVIDER_SEGMENTS[i];
          collideSegment(b, w[0], w[1], w[2], w[3], w[4], 0, null);
        }

        /* 最下排隔圆下方的隔板（矩形三边线段） */
        for (let i = 0; i < BOTTOM_PLATE_SEGMENTS.length; i++) {
          const w = BOTTOM_PLATE_SEGMENTS[i];
          collideSegment(b, w[0], w[1], w[2], w[3], w[4], 0, null);
        }

        /* 上下两排隔圆：每个圆都参与碰撞（不可穿过、会反弹） */
        for (let i = 0; i < ALL_PEGS.length; i++) {
          const p = ALL_PEGS[i];
          const hit = collideCircle(b, p, PEG_E, 0);
          if (hit) {
            s.pegFlash[p.flashIndex] = 0.24;
            toppleFromPeg(b, p, hit);
          }
        }

        clampSpeed(b);

        if (!Number.isFinite(b.x) || !Number.isFinite(b.y)
          || !Number.isFinite(b.vx) || !Number.isFinite(b.vy)) {
          resetRound(s, "数值异常 · 已重置", false);
          return;
        }

        /* 发射槽回收：力度不够，球没越过分隔墙顶端，落回槽底。
           这不是落缝，直接回到待发状态，可重新蓄力。 */
        if (b.x > TABLE_RIGHT && b.y > LANE_BOTTOM_Y - 10) {
          resetRound(s, "力度不足 · 回到发射槽", false);
          return;
        }

        /* 进入最下方缝：球顶已低于全部隔圆底缘且球心在主台面内。先记下缝，
           球继续运动，由上面的吸附力把它拉到下方圆圆心；重合且静止后再结算。 */
        if (s.seatGap < 0 && b.x <= TABLE_RIGHT && b.y >= DROP_Y) {
          s.seatGap = gapAtX(b.x);
        }
        if (s.seatGap >= 0) {
          const target = GAPS[s.seatGap];
          const dist = Math.hypot(b.x - target.cx, b.y - BOTTOM_GAP_RING_Y);
          const speed2 = b.vx * b.vx + b.vy * b.vy;
          if (dist <= GAP_SEAT_CAPTURE_DISTANCE
            && speed2 <= GAP_SEAT_CAPTURE_SPEED * GAP_SEAT_CAPTURE_SPEED) {
            b.x = target.cx;
            b.y = BOTTOM_GAP_RING_Y;
            b.vx = 0;
            b.vy = 0;
            finishDrop(s, b);
            return;
          }
        }

        /* 防御：任何原因让球逃出画布，都视作未完成并回到待发。 */
        if (b.y > H + 32 || b.y < -64 || b.x < -32 || b.x > W + 32) {
          resetRound(s, "球已离开台面 · 已重置", false);
          return;
        }
      }
    }

    /* ------------------------------------------------------------ 绘制 */

    function line(ctx, x1, y1, x2, y2, color, width) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineCap = "round";
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }

    function disc(ctx, x, y, r, fill, stroke, sw) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.lineWidth = sw || 2;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    }

    function roundedRect(ctx, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.lineTo(x + w - rr, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
      ctx.lineTo(x + w, y + h - rr);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      ctx.lineTo(x + rr, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
      ctx.lineTo(x, y + rr);
      ctx.quadraticCurveTo(x, y, x + rr, y);
      ctx.closePath();
    }

    const SEVEN_SEGMENT_DIGITS = {
      0: "ABCDEF",
      1: "BC",
      2: "ABGED",
      3: "ABGCD",
      4: "FGBC",
      5: "AFGCD",
      6: "AFGECD",
      7: "ABC",
      8: "ABCDEFG",
      9: "ABCDFG",
    };

    function drawSevenSegmentDigit(ctx, digit, x, y, w, h, thickness, onColor, offColor) {
      const on = SEVEN_SEGMENT_DIGITS[digit] || "";
      const t = thickness;
      const g = Math.max(0.8, t * 0.3);
      const verticalH = h / 2 - t - 1.5 * g;
      const topV = y + t + g;
      const bottomV = y + h / 2 + g * 0.5;
      const barX = x + t + g;
      const barW = w - 2 * t - 2 * g;
      const segments = {
        A: [barX, y, barW, t],
        G: [barX, y + (h - t) / 2, barW, t],
        D: [barX, y + h - t, barW, t],
        F: [x, topV, t, verticalH],
        B: [x + w - t, topV, t, verticalH],
        E: [x, bottomV, t, verticalH],
        C: [x + w - t, bottomV, t, verticalH],
      };
      for (let pass = 0; pass < 2; pass++) {
        ctx.save();
        if (pass) {
          /* 点亮的字段用霓虹主色 / 强调色并加同色辉光。 */
          ctx.fillStyle = onColor || COLORS.main;
          ctx.shadowColor = onColor || COLORS.main;
          ctx.shadowBlur = 6;
        } else {
          /* 熄灭的字段只留很淡的同色残影，仍能读出完整的七段轮廓。 */
          ctx.fillStyle = offColor || COLORS.lcdCyanOff;
        }
        for (const key of "ABCDEFG") {
          if (on.includes(key) !== Boolean(pass)) continue;
          const seg = segments[key];
          roundedRect(ctx, seg[0], seg[1], seg[2], seg[3], Math.min(seg[2], seg[3]) / 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    function formatLcdNumber(value, digits) {
      const safe = Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
      return String(safe).padStart(digits, "0").slice(-digits);
    }

    function strokeNeonFrame(ctx, x, y, w, h, r, strokeColor, glowColor, glowBlur) {
      roundedRect(ctx, x, y, w, h, r);
      ctx.fillStyle = COLORS.frameFill;
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.5;
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = glowBlur;
      ctx.stroke();
      ctx.restore();
    }

    function drawTopFrames(ctx, s) {
      ctx.save();
      /* 顶部展示层的深色霓虹底板：左上泛青、右下泛粉，叠细扫描线。 */
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(0, 0, W, TOP_TRAY_H);
      if (typeof ctx.createLinearGradient === "function") {
        const tray = ctx.createLinearGradient(0, 0, W, TOP_TRAY_H);
        tray.addColorStop(0, COLORS.trayCyan);
        tray.addColorStop(0.46, COLORS.auraCyanZero);
        tray.addColorStop(0.54, COLORS.auraPinkZero);
        tray.addColorStop(1, COLORS.trayPink);
        ctx.fillStyle = tray;
        ctx.fillRect(0, 0, W, TOP_TRAY_H);
      }
      ctx.fillStyle = COLORS.scanline;
      for (let sy = 0; sy < TOP_TRAY_H; sy += 4) ctx.fillRect(0, sy, W, 1);

      /* 上排三框：总分与倍率走青色主调，得分用粉色强调；投注框同用强调色。 */
      for (let i = 0; i < TOP_BOX_XS.length; i++) {
        const accent = i === 2;
        strokeNeonFrame(
          ctx,
          TOP_BOX_XS[i],
          TOP_BOX_Y,
          TOP_BOX_WIDTHS[i],
          TOP_BOX_HEIGHTS[i],
          TOP_BOX_RADIUS,
          accent ? COLORS.accentFrame : COLORS.frameStroke,
          accent ? COLORS.accentGlow : COLORS.frameGlow,
          accent ? 14 : 10,
        );
      }
      strokeNeonFrame(
        ctx,
        TOP_BOX_LOWER_X,
        TOP_BOX_LOWER_Y,
        TOP_BOX_LOWER_WIDTH,
        TOP_BOX_SIDE_HEIGHT,
        TOP_BOX_RADIUS,
        COLORS.accentFrame,
        COLORS.accentGlow,
        12,
      );

      /* 中文标题：苹方 / 微软雅黑 / Noto Sans SC，12px 辅助字号。 */
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = '700 ' + TOP_BOX_CAPTION_FONT_SIZE
        + 'px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';
      ctx.save();
      ctx.fillStyle = COLORS.text;
      ctx.shadowColor = COLORS.mainGlow;
      ctx.shadowBlur = 7;
      for (let i = 0; i < TOP_BOX_CAPTIONS.length; i++) {
        ctx.fillText(TOP_BOX_CAPTIONS[i], TOP_BOX_CAPTION_XS[i], TOP_BOX_CAPTION_YS[i]);
      }
      ctx.restore();

      /* 倍率框内五个小圆角框 + 圆形框体。 */
      ctx.font = '700 ' + TOP_BOX_BADGE_FONT_SIZE + 'px "Consolas","Courier New",monospace';
      for (let i = 0; i < TOP_BOX_INNER_XS.length; i++) {
        const cx = TOP_BOX_INNER_XS[i] + TOP_BOX_INNER_WIDTH / 2;
        const lit = !!s && s.litMultiplier === i;
        roundedRect(
          ctx,
          TOP_BOX_INNER_XS[i],
          TOP_BOX_INNER_Y,
          TOP_BOX_INNER_WIDTH,
          TOP_BOX_INNER_HEIGHT,
          TOP_BOX_INNER_RADIUS,
        );
        ctx.fillStyle = lit ? COLORS.accentFaint : COLORS.innerFill;
        ctx.fill();
        ctx.save();
        ctx.strokeStyle = lit ? COLORS.accent : COLORS.innerStroke;
        ctx.lineWidth = lit ? 1.4 : 1.1;
        ctx.shadowColor = lit ? COLORS.accentGlow : COLORS.frameGlow;
        ctx.shadowBlur = lit ? 10 : 3;
        ctx.stroke();
        ctx.restore();

        if (lit) {
          /* 亮灯：粉色霓虹灯珠 + 多层光晕 + 白色灯芯高光。 */
          disc(ctx, cx, TOP_BOX_BADGE_Y, TOP_BOX_BADGE_RADIUS + 5.2, COLORS.accentFaint, null, 0);
          disc(ctx, cx, TOP_BOX_BADGE_Y, TOP_BOX_BADGE_RADIUS + 2.8, COLORS.accentSoft, null, 0);
          ctx.save();
          ctx.shadowColor = COLORS.accentGlow;
          ctx.shadowBlur = 18;
          disc(ctx, cx, TOP_BOX_BADGE_Y, TOP_BOX_BADGE_RADIUS, COLORS.accent, COLORS.text, 1.2);
          ctx.restore();
          disc(
            ctx,
            cx - TOP_BOX_BADGE_RADIUS * 0.28,
            TOP_BOX_BADGE_Y - TOP_BOX_BADGE_RADIUS * 0.30,
            TOP_BOX_BADGE_RADIUS * 0.23,
            COLORS.ball,
            null,
            0,
          );
        } else {
          /* 未亮的圆形框体：深底 + 青色霓虹描边与微弱内圈。 */
          disc(ctx, cx, TOP_BOX_BADGE_Y, TOP_BOX_BADGE_RADIUS, COLORS.badgeOff, COLORS.ringIdleStroke, 1.1);
          disc(ctx, cx, TOP_BOX_BADGE_Y, TOP_BOX_BADGE_RADIUS - 1.5, COLORS.mainFaint, COLORS.innerStrokeSoft, 0.7);
        }

        /* 圆填亮后，倍率数字仍以强调色画在圆下方。 */
        ctx.save();
        ctx.fillStyle = COLORS.accent;
        ctx.shadowColor = COLORS.accentGlow;
        ctx.shadowBlur = 6;
        ctx.fillText(TOP_BOX_BADGE_LABELS[i], cx, TOP_BOX_LABEL_Y);
        ctx.restore();
      }

      const lcdTexts = s ? [
        formatLcdNumber(s.totalScore, TOP_BOX_LCD_COUNTS[0]),
        formatLcdNumber(s.score, TOP_BOX_LCD_COUNTS[1]),
        formatLcdNumber(s.bet, TOP_BOX_LCD_COUNTS[2]),
      ] : TOP_BOX_LCD_VALUES;
      const lcdTints = [
        { on: COLORS.main, off: COLORS.lcdCyanOff },
        { on: COLORS.accent, off: COLORS.lcdPinkOff },
        { on: COLORS.accent, off: COLORS.lcdPinkOff },
      ];
      for (let side = 0; side < TOP_BOX_LCD_VALUES.length; side++) {
        const text = lcdTexts[side];
        const startX = TOP_BOX_LCD_STARTS[side];
        const digitWidth = TOP_BOX_LCD_WIDTHS[side];
        for (let i = 0; i < text.length; i++) {
          drawSevenSegmentDigit(
            ctx,
            text[i],
            startX + i * (digitWidth + TOP_BOX_LCD_GAP),
            TOP_BOX_LCD_YS[side],
            digitWidth,
            TOP_BOX_LCD_HEIGHT,
            TOP_BOX_LCD_SEGMENT_THICKNESSES[side],
            lcdTints[side].on,
            lcdTints[side].off,
          );
        }
      }
      ctx.restore();
    }

    function draw(ctx, s) {
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.clearRect(0, 0, W, VIEW_H);

      /* 底色、顶部框体与点阵 */
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(0, 0, W, VIEW_H);
      drawTopFrames(ctx, s);
      ctx.save();
      ctx.translate(0, BOARD_OFFSET_Y);
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(0, BOARD_TOP_LOCAL, W, H - BOARD_TOP_LOCAL);

      /* 棋盘内的霓虹环境光：上部青色极光 + 右下粉色透光。只是底色渐变。 */
      if (typeof ctx.createRadialGradient === "function") {
        let aura = ctx.createRadialGradient(154, TOP_WALL_Y + 106, 0, 154, TOP_WALL_Y + 106, 288);
        aura.addColorStop(0, COLORS.auraCyan);
        aura.addColorStop(0.55, COLORS.auraCyanMid);
        aura.addColorStop(1, COLORS.auraCyanZero);
        ctx.fillStyle = aura;
        ctx.fillRect(0, BOARD_TOP_LOCAL, W, H - BOARD_TOP_LOCAL);
        aura = ctx.createRadialGradient(326, PEG_Y - 30, 0, 326, PEG_Y - 30, 226);
        aura.addColorStop(0, COLORS.auraPink);
        aura.addColorStop(0.58, COLORS.auraPinkMid);
        aura.addColorStop(1, COLORS.auraPinkZero);
        ctx.fillStyle = aura;
        ctx.fillRect(0, BOARD_TOP_LOCAL, W, H - BOARD_TOP_LOCAL);
      }

      /* 细扫描线：从顶墙描边上沿开始，叠在棋盘底色之上、网格与灯带之下。 */
      ctx.fillStyle = COLORS.scanline;
      for (let sy = BOARD_TOP_LOCAL; sy < H; sy += 4) ctx.fillRect(0, sy, W, 1);

      /* 大量霓虹网格线：每 20px 一条细线，每 100px 一条带青色辉光的主线。 */
      ctx.save();
      /* 网格线用平头端点，避免圆头线帽向上探出顶墙描边上沿。 */
      ctx.lineCap = "butt";
      for (let x = 0, gi = 0; x <= W; x += 20, gi++) {
        const major = gi % 5 === 0;
        ctx.beginPath();
        ctx.moveTo(x, BOARD_TOP_LOCAL);
        ctx.lineTo(x, H);
        ctx.strokeStyle = major ? COLORS.gridMajor : COLORS.grid;
        ctx.lineWidth = major ? 1.3 : 1;
        ctx.shadowColor = COLORS.mainGlow;
        ctx.shadowBlur = major ? 6 : 0;
        ctx.stroke();
      }
      for (let y = TOP_WALL_Y, gi = 0; y <= H; y += 20, gi++) {
        const major = gi % 5 === 0;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.strokeStyle = major ? COLORS.gridMajor : COLORS.grid;
        ctx.lineWidth = major ? 1.3 : 1;
        ctx.shadowColor = COLORS.mainGlow;
        ctx.shadowBlur = major ? 6 : 0;
        ctx.stroke();
      }
      ctx.restore();
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";

      /* 底部 12 个间隙的引导框与圆形框体（仅用于显示，不参与碰撞） */
      for (let i = 0; i < GAPS.length; i++) {
        const g = GAPS[i];
        const lit = !!(s.bottomLit && s.bottomLit[i]);
        roundedRect(
          ctx,
          g.x1 + BOTTOM_GAP_GUIDE_INSET,
          BOTTOM_GAP_GUIDE_Y,
          g.x2 - g.x1 - 2 * BOTTOM_GAP_GUIDE_INSET,
          BOTTOM_GAP_GUIDE_HEIGHT,
          3,
        );
        ctx.fillStyle = COLORS.gap;
        ctx.fill();
        ctx.save();
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = COLORS.gapLine;
        ctx.shadowColor = COLORS.mainGlow;
        ctx.shadowBlur = 4;
        ctx.stroke();
        ctx.restore();
        /* 不绘制原来的 01–12 序号，改为每个间隙下方一个圆形框体。 */
        if (lit) {
          disc(ctx, g.cx, BOTTOM_GAP_RING_Y, BOTTOM_GAP_RING_RADIUS + 5.6, COLORS.accentFaint, null, 0);
          disc(ctx, g.cx, BOTTOM_GAP_RING_Y, BOTTOM_GAP_RING_RADIUS + 3.2, COLORS.accentSoft, null, 0);
        } else {
          disc(ctx, g.cx, BOTTOM_GAP_RING_Y, BOTTOM_GAP_RING_RADIUS + 2.4, COLORS.ringIdleHalo, null, 0);
        }
        ctx.save();
        ctx.shadowColor = lit ? COLORS.accentGlow : COLORS.mainGlow;
        ctx.shadowBlur = lit ? 15 : 5;
        disc(
          ctx,
          g.cx,
          BOTTOM_GAP_RING_Y,
          BOTTOM_GAP_RING_RADIUS,
          lit ? COLORS.ringLit : COLORS.ringIdleFill,
          lit ? COLORS.text : COLORS.ringIdleStroke,
          lit ? 1.5 : 1.3,
        );
        ctx.restore();
        if (lit) {
          /* 亮起的灯环上一粒白色高光，像真正通电的霓虹灯珠。 */
          disc(
            ctx,
            g.cx - BOTTOM_GAP_RING_RADIUS * 0.30,
            BOTTOM_GAP_RING_Y - BOTTOM_GAP_RING_RADIUS * 0.32,
            BOTTOM_GAP_RING_RADIUS * 0.24,
            COLORS.ball,
            null,
            0,
          );
        }
      }

      /* 墙与导流板 */
      for (let i = 0; i < WALLS.length; i++) {
        const w = WALLS[i];
        /* 粗的半透明管身 + 细的青色霓虹灯芯与同色辉光。 */
        line(ctx, w[0], w[1], w[2], w[3], COLORS.wallBody, TOP_WALL_STROKE);
        ctx.save();
        ctx.shadowColor = COLORS.mainGlow;
        ctx.shadowBlur = 11;
        line(ctx, w[0], w[1], w[2], w[3], COLORS.main, 2.2);
        ctx.restore();
      }

      /* 加厚发射槽隔墙：宽度 0.9d，顶部两角 0.35d 倒角 */
      ctx.beginPath();
      ctx.moveTo(DIVIDER_LEFT, LANE_BOTTOM_Y);
      ctx.lineTo(DIVIDER_LEFT, DIVIDER_CHAMFER_Y);
      ctx.lineTo(DIVIDER_LEFT + DIVIDER_CHAMFER_X, LANE_TOP_Y);
      ctx.lineTo(DIVIDER_RIGHT - DIVIDER_CHAMFER_X, LANE_TOP_Y);
      ctx.lineTo(DIVIDER_RIGHT, DIVIDER_CHAMFER_Y);
      ctx.lineTo(DIVIDER_RIGHT, LANE_BOTTOM_Y);
      ctx.closePath();
      ctx.fillStyle = COLORS.dividerFill;
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = COLORS.main;
      ctx.lineWidth = 2;
      ctx.shadowColor = COLORS.mainGlow;
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.restore();
      line(ctx, DIVIDER_RIGHT - 3.2, DIVIDER_CHAMFER_Y + 2,
        DIVIDER_RIGHT - 3.2, LANE_BOTTOM_Y - 3, COLORS.dividerGlint, 1.2);

      /* 最下排隔圆下方的隔板：厚度 PEG_R，下端面距隔圆圆心 PEG_DIAMETER */
      for (let i = 0; i < PEGS.length; i++) {
        const px = PEGS[i].x;
        ctx.save();
        ctx.shadowColor = COLORS.mainGlow;
        ctx.shadowBlur = 5;
        ctx.fillStyle = COLORS.plate;
        ctx.fillRect(px - BOTTOM_PLATE_HALF, BOTTOM_PLATE_TOP_Y,
          BOTTOM_PLATE_THICKNESS, BOTTOM_PLATE_TIP_Y - BOTTOM_PLATE_TOP_Y);
        ctx.restore();
        ctx.fillStyle = COLORS.text;
        ctx.fillRect(px - BOTTOM_PLATE_HALF, BOTTOM_PLATE_TOP_Y,
          BOTTOM_PLATE_THICKNESS, 1);
      }

      /* 上下两排隔圆：半径严格等于 PEG_R（可碰撞） */
      for (let i = 0; i < ALL_PEGS.length; i++) {
        const p = ALL_PEGS[i];
        const f = Math.min(1, s.pegFlash[p.flashIndex] / 0.24);
        if (f > 0) {
          /* 被弹珠撞到时：青色灯珠切换为粉色强调光，光晕随撞击状态衰减。 */
          disc(ctx, p.x, p.y, p.r + 4.8 * f, COLORS.accentFaint, null, 0);
          disc(ctx, p.x, p.y, p.r + 2.5 * f, COLORS.accentSoft, null, 0);
          ctx.save();
          ctx.shadowColor = COLORS.accentGlow;
          ctx.shadowBlur = 9;
          disc(ctx, p.x, p.y, p.r, COLORS.accent, null, 0);
          ctx.restore();
          if (f > 0.25) {
            disc(ctx, p.x, p.y, p.r * 0.46, COLORS.ball, null, 0);
          }
        } else {
          /* 常态：青色霓虹小灯珠 = 细芯 + 两层半透明光晕。 */
          disc(ctx, p.x, p.y, p.r + 1.9, COLORS.pegHaloSoft, null, 0);
          disc(ctx, p.x, p.y, p.r + 0.9, COLORS.pegHalo, null, 0);
          disc(ctx, p.x, p.y, p.r, COLORS.peg, null, 0);
        }
      }

      /* 发射槽蓄力条 */
      const ch = Math.min(1, s.plunger.charge / FULL_CHARGE_SECONDS);
      const chargeX = DIVIDER_RIGHT + 3.2;
      const chargeW = LANE_RIGHT - DIVIDER_RIGHT - 6.4;
      const chargeY = PLUNGE_Y - 14;
      ctx.fillStyle = COLORS.chargeBack;
      ctx.fillRect(chargeX, chargeY, chargeW, 42);
      if (ch > 0) {
        const fillY = chargeY + 39 - 34 * ch;
        ctx.save();
        ctx.shadowColor = COLORS.accentGlow;
        ctx.shadowBlur = 8 + 5 * ch;
        ctx.fillStyle = COLORS.accent;
        ctx.fillRect(chargeX + 2.2, fillY, chargeW - 4.4, 34 * ch);
        ctx.restore();
        /* 能量柱顶端的一线高光。 */
        ctx.fillStyle = COLORS.textDim;
        ctx.fillRect(chargeX + 2.2, fillY, chargeW - 4.4, Math.min(1.2, 34 * ch));
      }
      ctx.save();
      ctx.strokeStyle = COLORS.main;
      ctx.lineWidth = 1.5;
      ctx.shadowColor = COLORS.mainGlow;
      ctx.shadowBlur = 7;
      ctx.strokeRect(chargeX, chargeY, chargeW, 42);
      ctx.restore();

      /* 弹珠：待发时也画在发射槽里，蓄力时随柱塞略微下沉 */
      let ball = s.ball;
      if (!ball && s.phase === "ready") {
        ball = {
          x: PLUNGE_X,
          y: PLUNGE_Y + Math.min(4, s.plunger.charge * 3.2),
          r: BALL_R,
        };
      }
      const landedLit = s.phase === "dropped" && s.dropGap >= 0
        && !!(s.bottomLit && s.bottomLit[s.dropGap]);
      if (ball) {
        /* 发光球体：白热心 + 青色边缘 + 多层光晕；落在亮灯缝上时换成粉色光晕。 */
        disc(ctx, ball.x, ball.y, ball.r + 4.8,
          landedLit ? COLORS.accentFaint : COLORS.ballHaloSoft, null, 0);
        disc(ctx, ball.x, ball.y, ball.r + 2.4,
          landedLit ? COLORS.accentSoft : COLORS.ballHalo, null, 0);
        let sphereFill = COLORS.ball;
        if (typeof ctx.createRadialGradient === "function") {
          const sphere = ctx.createRadialGradient(
            ball.x - ball.r * 0.34,
            ball.y - ball.r * 0.38,
            ball.r * 0.08,
            ball.x,
            ball.y,
            ball.r * 1.08,
          );
          sphere.addColorStop(0, COLORS.ball);
          sphere.addColorStop(0.5, COLORS.ballTint);
          sphere.addColorStop(1, COLORS.main);
          sphereFill = sphere;
        }
        ctx.save();
        ctx.shadowColor = landedLit ? COLORS.accentGlow : COLORS.ballGlow;
        ctx.shadowBlur = landedLit ? 18 : 13;
        disc(ctx, ball.x, ball.y, ball.r, sphereFill, COLORS.ballEdge, 1.5);
        ctx.restore();
        disc(ctx, ball.x - ball.r * 0.29, ball.y - ball.r * 0.33, ball.r * 0.29, COLORS.ball, null, 0);
      }

      /* 力度不足等提示（不再显示“落入XX号间隙”结果条） */
      if (s.msg && s.msgT > 0) {
        ctx.save();
        ctx.font = '700 12px "PingFang SC","Microsoft YaHei","Noto Sans SC","Courier New",sans-serif';
        const tw = ctx.measureText(s.msg).width;
        const bw = Math.min(TABLE_RIGHT - TABLE_LEFT - 24, tw + 28);
        const bx = (TABLE_LEFT + TABLE_RIGHT) / 2 - bw / 2;
        roundedRect(ctx, bx, 62, bw, 30, 5);
        ctx.fillStyle = COLORS.dark;
        ctx.fill();
        ctx.strokeStyle = COLORS.danger;
        ctx.lineWidth = 1.5;
        ctx.shadowColor = COLORS.dangerGlow;
        ctx.shadowBlur = 10;
        ctx.stroke();
        ctx.fillStyle = COLORS.text;
        ctx.shadowColor = COLORS.dangerGlow;
        ctx.shadowBlur = 4;
        ctx.textAlign = "center";
        ctx.fillText(s.msg, (TABLE_LEFT + TABLE_RIGHT) / 2, 78);
        ctx.restore();
      }
      ctx.restore();
    }

    /* -------------------------------------------------------------- CSS */

    const CSS = `
.gdp-root{position:fixed;inset:0;pointer-events:none;z-index:2147483001;
  font-family:"PingFang SC","Microsoft YaHei","Noto Sans SC",-apple-system,BlinkMacSystemFont,sans-serif;
  --gdp-bg:#0a0a14;--gdp-bg2:#0e1024;
  --gdp-main:#00e5ff;--gdp-accent:#ff2d95;--gdp-danger:#ff1744;--gdp-text:#e0f7fa;
  --gdp-fg:var(--gdp-text);--gdp-fg2:rgba(224,247,250,.68);--gdp-fg3:rgba(224,247,250,.54);
  --gdp-line:rgba(0,229,255,.20);--gdp-line2:rgba(0,229,255,.46);color:var(--gdp-fg)}
.gdp-root *{box-sizing:border-box}
@keyframes gdp-panel-in{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
.gdp-fab{position:absolute;right:18px;bottom:148px;pointer-events:auto;display:flex;align-items:center;gap:7px;min-height:44px;
  padding:9px 14px 9px 11px;border-radius:999px;cursor:pointer;border:1px solid var(--gdp-line2);
  background:var(--gdp-bg);color:var(--gdp-text);
  box-shadow:0 0 14px rgba(0,229,255,.22),0 6px 20px rgba(0,0,0,.35);
  font-size:13px;font-weight:600;letter-spacing:.04em;
  transition:transform .14s cubic-bezier(.25,.1,.25,1),border-color .14s ease,box-shadow .14s ease,color .14s ease}
.gdp-fab:hover{transform:translateY(-2px);border-color:var(--gdp-main);color:var(--gdp-main);
  box-shadow:0 0 18px rgba(0,229,255,.5),0 0 34px rgba(255,45,149,.16),0 6px 20px rgba(0,0,0,.4)}
.gdp-fab:focus-visible,.gdp-x:focus-visible,.gdp-mini:focus-visible,.gdp-btn:focus-visible{outline:2px solid var(--gdp-main);outline-offset:2px}
.gdp-fab-ico{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;
  background:var(--gdp-main);color:var(--gdp-bg);font-size:12px;font-weight:800;
  box-shadow:0 0 10px rgba(0,229,255,.85),0 0 18px rgba(0,229,255,.4)}
.gdp-panel{position:absolute;right:16px;bottom:16px;width:min(400px,calc(100vw - 32px));
  height:min(720px,calc(100vh - 32px));pointer-events:auto;display:flex;flex-direction:column;
  overflow:hidden;border:1px solid var(--gdp-line2);border-radius:12px;
  background:radial-gradient(120% 60% at 50% 0%,rgba(0,229,255,.11),rgba(0,229,255,0) 62%),var(--gdp-bg);
  color:var(--gdp-fg);
  box-shadow:inset 0 0 0 1px rgba(0,229,255,.12),0 0 24px rgba(0,229,255,.22),0 0 54px rgba(255,45,149,.12),0 18px 54px rgba(0,0,0,.55);
  animation:gdp-panel-in .26s cubic-bezier(.34,1.56,.64,1)}
.gdp-gameover{position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;
  padding:24px;background:rgba(0,0,0,.58);pointer-events:auto}
.gdp-gameover-card{width:min(300px,100%);padding:22px 20px;border:1px solid var(--gdp-danger);border-radius:12px;
  background:var(--gdp-bg2);
  box-shadow:0 0 22px rgba(255,23,68,.36),0 0 48px rgba(255,45,149,.14),0 18px 50px rgba(0,0,0,.55);text-align:center}
.gdp-gameover-card strong{display:block;margin-bottom:8px;font-size:24px;line-height:1.5;letter-spacing:.12em;color:var(--gdp-danger);
  text-shadow:0 0 12px rgba(255,23,68,.8),0 0 24px rgba(255,45,149,.28)}
.gdp-gameover-card p{margin:0 0 16px;font-size:14px;line-height:1.6;color:var(--gdp-fg2)}
.gdp-head{flex:none;display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--gdp-line);
  background:repeating-linear-gradient(0deg,rgba(0,229,255,.055) 0 1px,transparent 1px 4px),linear-gradient(90deg,rgba(0,229,255,.12),rgba(255,45,149,.07))}
.gdp-head-t{font-size:24px;line-height:1.2;font-weight:700;letter-spacing:.12em;color:var(--gdp-text);
  text-shadow:0 0 10px rgba(0,229,255,.78),0 0 22px rgba(255,45,149,.32)}
.gdp-head-sub{font-size:12px;letter-spacing:.16em;color:var(--gdp-accent);font-weight:700}
.gdp-x{position:relative;margin-left:auto;width:32px;height:32px;flex:none;border:1px solid var(--gdp-line);border-radius:8px;
  background:rgba(0,229,255,.04);color:var(--gdp-fg2);cursor:pointer;font-size:20px;line-height:1;
  transition:color .12s ease,border-color .12s ease,background-color .12s ease,box-shadow .12s ease,transform .12s ease}
.gdp-x:hover{color:var(--gdp-main);border-color:var(--gdp-main);background:rgba(0,229,255,.10);box-shadow:0 0 10px rgba(0,229,255,.28)}
.gdp-x:active{transform:scale(.96)}
.gdp-x::after{content:"";position:absolute;inset:-6px}
.gdp-hud{flex:none;display:flex;border-bottom:1px solid var(--gdp-line);
  background:repeating-linear-gradient(0deg,rgba(0,229,255,.035) 0 1px,transparent 1px 4px),var(--gdp-bg2)}
.gdp-hud-cell{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px;padding:7px 10px;border-right:1px solid var(--gdp-line)}
.gdp-hud-cell:last-child{border-right:0}
.gdp-hud-cell b{font-size:12px;line-height:1.5;letter-spacing:.12em;color:var(--gdp-fg2);font-weight:500}
.gdp-hud-cell span{font-family:"Consolas","Courier New",monospace;font-size:16px;line-height:1.5;font-weight:700;color:var(--gdp-main);
  text-shadow:0 0 9px rgba(0,229,255,.48);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gdp-hud-cell:first-child span{font-family:inherit;font-size:14px;font-weight:600;letter-spacing:.08em;color:var(--gdp-accent);
  text-shadow:0 0 9px rgba(255,45,149,.5)}
.gdp-canvas-wrap{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;
  overflow:hidden;background:var(--gdp-bg);position:relative}
.gdp-canvas{display:block;touch-action:none;image-rendering:auto;max-width:100%;max-height:100%}
.gdp-ctrl{flex:none;display:flex;align-items:stretch;gap:7px;padding:8px 10px;border-top:1px solid var(--gdp-line);
  background:linear-gradient(180deg,rgba(0,229,255,.035),rgba(255,45,149,.025)),var(--gdp-bg2)}
.gdp-btn{flex:1;min-width:0;min-height:44px;padding:11px 8px;border:1px solid var(--gdp-line2);border-radius:10px;
  background:rgba(0,229,255,.045);color:var(--gdp-main);font-size:14px;font-weight:700;line-height:1.5;letter-spacing:.03em;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;font-family:inherit;user-select:none;-webkit-user-select:none;
  touch-action:none;text-shadow:0 0 8px rgba(0,229,255,.42);
  transition:transform .12s cubic-bezier(.25,.1,.25,1),background-color .12s ease,color .12s ease,border-color .12s ease,box-shadow .12s ease,opacity .12s ease}
.gdp-btn:hover:not(:disabled){background:rgba(0,229,255,.13);border-color:var(--gdp-main);
  box-shadow:0 0 14px rgba(0,229,255,.35),inset 0 0 14px rgba(0,229,255,.10)}
.gdp-btn:active:not(:disabled){background:var(--gdp-main);border-color:var(--gdp-main);color:var(--gdp-bg);
  box-shadow:0 0 18px rgba(0,229,255,.62);transform:translateY(1px) scale(.985);text-shadow:none}
.gdp-btn-busy{opacity:.66;cursor:default}
.gdp-btn:disabled{cursor:not-allowed}
.gdp-btn.gdp-start,.gdp-btn.gdp-bet{flex:none;width:82px;background:var(--gdp-accent);border-color:var(--gdp-accent);color:var(--gdp-bg);
  text-shadow:none;box-shadow:0 0 14px rgba(255,45,149,.40),0 0 26px rgba(255,45,149,.14)}
.gdp-btn.gdp-start:hover:not(:disabled),.gdp-btn.gdp-bet:hover:not(:disabled){background:var(--gdp-accent);border-color:var(--gdp-text);
  box-shadow:0 0 18px rgba(255,45,149,.62),0 0 34px rgba(255,45,149,.25);transform:translateY(-1px);filter:brightness(1.08)}
.gdp-btn.gdp-start:active:not(:disabled),.gdp-btn.gdp-bet:active:not(:disabled){background:var(--gdp-main);border-color:var(--gdp-main);
  color:var(--gdp-bg);box-shadow:0 0 18px rgba(0,229,255,.62);transform:translateY(1px) scale(.985);filter:none}
.gdp-btn.gdp-start:disabled,.gdp-btn.gdp-bet:disabled{opacity:.36;cursor:not-allowed;box-shadow:none;color:var(--gdp-text)}
.gdp-btn.gdp-restart{display:block;width:130px;flex:none;margin:0 auto;background:var(--gdp-accent);border-color:var(--gdp-accent);color:var(--gdp-bg);
  text-shadow:none;box-shadow:0 0 16px rgba(255,45,149,.50),0 0 30px rgba(255,45,149,.18)}
.gdp-btn.gdp-restart:hover:not(:disabled){background:var(--gdp-accent);border-color:var(--gdp-text);filter:brightness(1.08);
  box-shadow:0 0 18px rgba(255,45,149,.62),0 0 34px rgba(255,45,149,.25)}
.gdp-foot{flex:none;display:flex;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--gdp-line);
  font-size:12px;color:var(--gdp-fg3);line-height:1.5}
.gdp-foot-tip{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gdp-mini{position:relative;flex:none;min-height:30px;padding:4px 10px;border:1px solid var(--gdp-line);border-radius:6px;background:rgba(0,229,255,.03);
  color:var(--gdp-fg2);font-size:12px;line-height:1.5;cursor:pointer;white-space:nowrap;font-family:inherit;
  transition:color .12s ease,border-color .12s ease,background-color .12s ease,box-shadow .12s ease}
.gdp-mini:hover{color:var(--gdp-main);border-color:var(--gdp-main);background:rgba(0,229,255,.08);box-shadow:0 0 10px rgba(0,229,255,.28)}
.gdp-mini::after{content:"";position:absolute;inset:-7px}
.gdp-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;
  clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media (max-height:640px){
  .gdp-head{padding:7px 10px}
  .gdp-head-sub{font-size:11px}
  .gdp-hud-cell{padding:5px 10px}
  .gdp-ctrl{padding:6px 8px}
  .gdp-foot{padding:4px 10px}
}
@media (prefers-reduced-motion:reduce){
  .gdp-panel{animation:none}
  .gdp-fab,.gdp-x,.gdp-btn,.gdp-mini{transition:none}
}
`;

    /* ------------------------------------------------------------ 组件 */

    function isTyping(el) {
      if (!el) return false;
      const tag = el.tagName || "";
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable === true;
    }

    function isInteractiveControl(el) {
      if (!el) return false;
      const tag = (el.tagName || "").toUpperCase();
      if (tag === "BUTTON" || tag === "A" || tag === "SELECT" || tag === "SUMMARY") return true;
      if (typeof el.getAttribute === "function") {
        const role = el.getAttribute("role");
        if (role && /^(button|link|menuitem|checkbox|switch|tab|option|slider|combobox|textbox)$/i.test(role)) {
          return true;
        }
      }
      return false;
    }

    /* 游戏热键只在没有其他可操作控件持有焦点时生效。发射按钮本身例外：
       即使焦点在它上面，空格也继续执行按住蓄力/松开发射。 */
    function hotkeyAllowed(e, launchButton) {
      if (isTyping(e.target) || isTyping(window.document.activeElement)) return false;
      const active = window.document.activeElement;
      if (launchButton && (active === launchButton || e.target === launchButton)) return true;
      if (isInteractiveControl(active) || isInteractiveControl(e.target)) return false;
      return true;
    }

    function hudFromState(s) {
      return {
        phase: s.phase,
        charging: s.plunger.held,
        chargePct: Math.round(Math.min(1, s.plunger.charge / FULL_CHARGE_SECONDS) * 100),
        dropGap: s.dropGap,
        msg: s.msg || "",
        totalScore: s.totalScore,
        score: s.score,
        bet: s.bet,
        litMultiplier: s.litMultiplier,
        startRunning: s.startRunning,
        bottomLitCount: s.bottomLit ? s.bottomLit.filter(Boolean).length : 0,
        canStart: canStartRound(s),
        canBet: canBet(s),
        canLaunch: canLaunch(s),
        gameOver: !!s.gameOver,
      };
    }

    const INITIAL_HUD = {
      phase: "ready",
      charging: false,
      chargePct: 0,
      dropGap: -1,
      msg: "",
      totalScore: INITIAL_TOTAL_SCORE,
      score: INITIAL_SCORE,
      bet: INITIAL_BET,
      litMultiplier: -1,
      startRunning: false,
      bottomLitCount: 0,
      canStart: true,
      canBet: false,
      canLaunch: false,
      gameOver: false,
    };

    function sameHud(a, b) {
      return a.phase === b.phase && a.charging === b.charging
        && a.chargePct === b.chargePct && a.dropGap === b.dropGap
        && a.msg === b.msg && a.totalScore === b.totalScore
        && a.score === b.score && a.bet === b.bet
        && a.litMultiplier === b.litMultiplier && a.startRunning === b.startRunning
        && a.bottomLitCount === b.bottomLitCount
        && a.canStart === b.canStart && a.canBet === b.canBet
        && a.canLaunch === b.canLaunch && a.gameOver === b.gameOver;
    }

    function phaseLabel(hud) {
      if (hud.phase === "dropped") return "已落缝";
      if (hud.phase === "flying") return "运动中";
      if (hud.charging) return "蓄力中";
      return "待发射";
    }

    function launchLabel(hud) {
      if (hud.charging) return "松开发射 · " + hud.chargePct + "%";
      if (hud.phase === "flying") return "弹珠运动中…";
      if (hud.phase === "dropped") return "先按开始";
      if (!hud.canLaunch) {
        if (hud.litMultiplier < 0) return "先按开始";
        if (hud.bet > 0 && hud.totalScore < hud.bet) return "总分不足 · 先投注";
        return "先投注";
      }
      return "按住蓄力 · 松开发射";
    }

    function liveStatus(hud) {
      if (hud.phase === "dropped" && hud.dropGap >= 0) {
        if (hud.gameOver) return "游戏结束，总分和得分都为 0，请重开";
        return "本次得分 " + hud.score + "；按开始结算并开始下一轮";
      }
      if (hud.phase === "flying") return "弹珠已发射，正在台面中运动";
      if (hud.startRunning) return "倍率圆形正在随机亮灭";
      if (hud.litMultiplier >= 0) {
        return "倍率 " + MULTIPLIER_VALUES[hud.litMultiplier] + " 亮，下方亮起 "
          + hud.bottomLitCount + " 个圆";
      }
      if (hud.msg) return hud.msg;
      if (hud.charging) return "正在蓄力";
      return "";
    }

    function GapDropOverlay() {
      const [open, setOpen] = useState(false);
      const [hud, setHud] = useState(INITIAL_HUD);
      const canvasRef = useRef(null);
      const wrapRef = useRef(null);
      const stRef = useRef(null);
      const hudRef = useRef(INITIAL_HUD);
      const launcherRef = useRef(null);
      const panelRef = useRef(null);
      const launchBtnRef = useRef(null);
      const startBtnRef = useRef(null);
      const wasOpenRef = useRef(false);
      const launchPointerRef = useRef(null);
      const launchKeyRef = useRef(false);
      const betPointerRef = useRef(null);
      const rafRef = useRef(0);

      useEffect(() => {
        if (!open) return undefined;

        if (!stRef.current) stRef.current = createGame();
        const st = stRef.current;
        if (st.dropGap < 0 && st.phase === "dropped") st.phase = "ready";
        const nextHud = hudFromState(st);
        if (!sameHud(hudRef.current, nextHud)) {
          hudRef.current = nextHud;
          setHud(nextHud);
        }

        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        if (!canvas || !wrap) return undefined;
        const ctx = canvas.getContext("2d");
        if (!ctx) return undefined;
        canvas.width = W * 2;
        canvas.height = VIEW_H * 2;

        const resize = () => {
          const cw = wrap.clientWidth || 360;
          const chh = wrap.clientHeight || 520;
          const scale = Math.max(0.05, Math.min(cw / W, chh / VIEW_H));
          canvas.style.width = Math.max(1, Math.floor(W * scale)) + "px";
          canvas.style.height = Math.max(1, Math.floor(VIEW_H * scale)) + "px";
        };
        resize();
        let ro = null;
        if (typeof window.ResizeObserver !== "undefined") {
          ro = new window.ResizeObserver(resize);
          ro.observe(wrap);
        }
        window.addEventListener("resize", resize);

        const onKeyDown = (e) => {
          const active = window.document.activeElement;
          if (e.key === "Escape" && panelRef.current
            && (active === null || active === window.document.body
              || active === window.document.documentElement
              || panelRef.current.contains(active))) {
            e.preventDefault();
            setOpen(false);
            return;
          }
          if (!hotkeyAllowed(e, launchBtnRef.current)) return;
          const k = e.key;
          if (k === " " || k === "Spacebar") {
            e.preventDefault();
            if (!e.repeat && canLaunch(st) && armPlunger(st)) launchKeyRef.current = true;
          } else if (k === "r" || k === "R") {
            e.preventDefault();
            launchPointerRef.current = null;
            launchKeyRef.current = false;
            betPointerRef.current = null;
            endBetHold(st);
            resetGame(st);
          }
        };
        const onKeyUp = (e) => {
          const k = e.key;
          if ((k === " " || k === "Spacebar") && launchKeyRef.current) {
            e.preventDefault();
            launchKeyRef.current = false;
            releasePlunger(st);
          }
        };
        const onPointerUp = (e) => {
          if (launchPointerRef.current === e.pointerId) {
            launchPointerRef.current = null;
            releasePlunger(st);
          }
          if (betPointerRef.current === e.pointerId) {
            betPointerRef.current = null;
            endBetHold(st);
          }
        };
        const onPointerCancel = (e) => {
          if (launchPointerRef.current === e.pointerId) {
            launchPointerRef.current = null;
            cancelCharge(st, "蓄力已取消");
          }
          if (betPointerRef.current === e.pointerId) {
            betPointerRef.current = null;
            endBetHold(st);
          }
        };
        const onBlur = () => {
          launchPointerRef.current = null;
          launchKeyRef.current = false;
          betPointerRef.current = null;
          endBetHold(st);
          cancelCharge(st, "蓄力已取消");
        };
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerCancel);
        window.addEventListener("blur", onBlur);

        const focusRaf = window.requestAnimationFrame(() => {
          const btn = launchBtnRef.current && !launchBtnRef.current.disabled
            ? launchBtnRef.current
            : startBtnRef.current;
          if (btn && typeof btn.focus === "function") btn.focus({ preventScroll: true });
        });

        let last = 0;
        const frame = (t) => {
          const dt = last ? Math.min(0.04, (t - last) / 1000) : 0.016;
          last = t;
          step(st, dt);
          draw(ctx, st);
          const next = hudFromState(st);
          if (!sameHud(hudRef.current, next)) {
            hudRef.current = next;
            setHud(next);
          }
          rafRef.current = window.requestAnimationFrame(frame);
        };
        rafRef.current = window.requestAnimationFrame(frame);

        return () => {
          if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
          window.cancelAnimationFrame(focusRaf);
          window.removeEventListener("keydown", onKeyDown);
          window.removeEventListener("keyup", onKeyUp);
          window.removeEventListener("pointerup", onPointerUp);
          window.removeEventListener("pointercancel", onPointerCancel);
          window.removeEventListener("blur", onBlur);
          window.removeEventListener("resize", resize);
          if (ro) ro.disconnect();
          launchPointerRef.current = null;
          launchKeyRef.current = false;
          betPointerRef.current = null;
          endBetHold(st);
          cancelCharge(st, "蓄力已取消");
        };
      }, [open]);

      useEffect(() => {
        if (open) {
          wasOpenRef.current = true;
          return undefined;
        }
        if (!wasOpenRef.current) return undefined;
        wasOpenRef.current = false;
        const raf = window.requestAnimationFrame(() => {
          if (launcherRef.current && typeof launcherRef.current.focus === "function") {
            launcherRef.current.focus({ preventScroll: true });
          }
        });
        return () => window.cancelAnimationFrame(raf);
      }, [open]);

      const launchDown = (e) => {
        const st = stRef.current;
        if (!st || !canLaunch(st)) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (launchPointerRef.current !== null) return;
        if (e.pointerType !== "mouse") e.preventDefault();
        if (!armPlunger(st)) return;
        launchPointerRef.current = e.pointerId;
        try {
          if (e.currentTarget && typeof e.currentTarget.setPointerCapture === "function") {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        } catch (err) {
          /* 某些触屏/自动化环境不支持指针捕获，窗口级 pointerup 仍是兜底。 */
        }
      };

      const doReset = () => {
        launchPointerRef.current = null;
        launchKeyRef.current = false;
        const st = stRef.current;
        if (st) {
          betPointerRef.current = null;
          endBetHold(st);
          resetGame(st);
        }
      };

      const doStart = () => {
        const st = stRef.current;
        if (!st || !startLights(st)) return;
        const next = hudFromState(st);
        hudRef.current = next;
        setHud(next);
      };

      const betDown = (e) => {
        const st = stRef.current;
        if (!st) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (betPointerRef.current !== null) return;
        if (!beginBetHold(st)) return;
        betPointerRef.current = e.pointerId;
        try {
          if (e.currentTarget && typeof e.currentTarget.setPointerCapture === "function") {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        } catch (err) {
          /* 窗口级 pointerup 仍是兜底。 */
        }
      };

      const betClick = (e) => {
        if (e.detail !== 0) return;
        const st = stRef.current;
        if (st) stakeBet(st, 1);
      };

      /* 辅助技术 / 键盘 Enter 触发的原生 click 没有按住阶段：直接以 80%
         蓄力发一球。鼠标与触摸产生的 click（detail !== 0）已在 pointer
         down/up 流程中处理，这里忽略，避免一次按压发两次球。 */
      const launchClick = (e) => {
        if (e.detail !== 0) return;
        const st = stRef.current;
        if (!st || !canLaunch(st)) return;
        if (armPlunger(st)) {
          st.plunger.charge = FULL_CHARGE_SECONDS * 0.8;
          releasePlunger(st);
        }
      };

      const canStart = hud.canStart;
      const canvasLabel = "竖屏弹珠台：右侧加厚发射槽隔墙与蓄力发射槽，顶部导流板，上下边界之间铺开 11 排等边三角点阵的隔圆，底部 12 个间隙"
        + "；总分 " + formatLcdNumber(hud.totalScore, TOP_BOX_LCD_COUNTS[0])
        + "，得分 " + formatLcdNumber(hud.score, TOP_BOX_LCD_COUNTS[1])
        + "，投注 " + formatLcdNumber(hud.bet, TOP_BOX_LCD_COUNTS[2])
        + (hud.startRunning
          ? "；倍率圆形亮灭中"
          : hud.litMultiplier >= 0
            ? "；倍率 " + MULTIPLIER_VALUES[hud.litMultiplier] + " 亮，下方亮起 " + hud.bottomLitCount + " 个圆"
            : "；倍率未亮");

      return h(
        "div",
        { className: "gdp-root" },
        h("style", null, CSS),
        !open
          ? h(
              "button",
              {
                type: "button",
                className: "gdp-fab",
                ref: launcherRef,
                title: "弹珠街机",
                "aria-label": "打开弹珠街机",
                onClick: () => setOpen(true),
              },
              h("span", { className: "gdp-fab-ico", "aria-hidden": "true" }, "●"),
              "弹珠街机"
            )
          : h(
              "section",
              {
                className: "gdp-panel",
                ref: panelRef,
                role: "dialog",
                "aria-modal": "false",
                "aria-label": "弹珠街机",
              },
              h(
                "div",
                {
                  className: "gdp-sr",
                  role: "status",
                  "aria-live": "polite",
                  "aria-atomic": "true",
                },
                liveStatus(hud)
              ),
              h(
                "div",
                { className: "gdp-head" },
                h("span", { className: "gdp-head-t" }, "弹珠街机"),
                h(
                  "button",
                  {
                    type: "button",
                    className: "gdp-x",
                    "aria-label": "关闭弹珠街机",
                    onClick: () => setOpen(false),
                  },
                  "×"
                )
              ),
              h(
                "div",
                { className: "gdp-hud" },
                h(
                  "div",
                  { className: "gdp-hud-cell" },
                  h("b", null, "阶段"),
                  h("span", null, phaseLabel(hud))
                ),
                h(
                  "div",
                  { className: "gdp-hud-cell" },
                  h("b", null, "蓄力"),
                  h("span", null, String(hud.chargePct).padStart(3, "0") + "%")
                )
              ),
              h(
                "div",
                { className: "gdp-canvas-wrap", ref: wrapRef },
                h("canvas", {
                  className: "gdp-canvas",
                  ref: canvasRef,
                  role: "img",
                  "aria-label": canvasLabel,
                })
              ),
              hud.gameOver
                ? h(
                    "div",
                    {
                      className: "gdp-gameover",
                      role: "alertdialog",
                      "aria-modal": "false",
                      "aria-label": "游戏结束",
                    },
                    h(
                      "div",
                      { className: "gdp-gameover-card" },
                      h("strong", null, "游戏结束"),
                      h("p", null, "总分和得分都为 0，请点「重开」再来一局。"),
                      h(
                        "button",
                        { type: "button", className: "gdp-btn gdp-restart", onClick: doReset },
                        "重开"
                      )
                    )
                  )
                : null,
              h(
                "div",
                { className: "gdp-ctrl" },
                h(
                  "button",
                  {
                    type: "button",
                    ref: startBtnRef,
                    className: "gdp-btn gdp-start",
                    disabled: !canStart,
                    onClick: doStart,
                    title: "开始随机亮灯",
                  },
                  "开始"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "gdp-btn gdp-bet",
                    disabled: !hud.canBet,
                    onPointerDown: betDown,
                    onClick: betClick,
                    title: "投注：点按加 1，按住加速累加",
                  },
                  "投注"
                ),
                h(
                  "button",
                  {
                    type: "button",
                    ref: launchBtnRef,
                    className: "gdp-btn" + (!hud.canLaunch ? " gdp-btn-busy" : ""),
                    disabled: !hud.canLaunch,
                    "aria-describedby": "gdp-launch-help",
                    onPointerDown: launchDown,
                    onClick: launchClick,
                  },
                  launchLabel(hud)
                )
              ),
              h(
                "div",
                { className: "gdp-foot" },
                h("span", { className: "gdp-foot-tip", id: "gdp-launch-help" }, "空格：按住蓄力 · 松开发射 · R 重置"),
                h("button", { type: "button", className: "gdp-mini", onClick: doReset }, "重置")
              )
            )
      );
    }

    /* ------------------------------------------------------------ 注册 */

    const inject = ["slots"];

    function apply(ctx) {
      ctx.slots.inject("shell.overlay", () =>
        ctx.slots.register(
          {
            name: "shell.overlay",
            id: NS,
            order: 60,
            label: () => "弹珠街机",
          },
          GapDropOverlay
        )
      );
    }

    exports.name = NS;
    exports.inject = inject;
    exports.apply = apply;
    exports.__internals = {
      createGame,
      resetRound,
      resetGame,
      canStartRound,
      canBet,
      canLaunch,
      startLights,
      finishDrop,
      finishStart,
      stepStart,
      hudFromState,
      launchLabel,
      placeBet,
      stakeBet,
      beginBetHold,
      endBetHold,
      stepBetHold,
      formatLcdNumber,
      armPlunger,
      cancelCharge,
      launchBall,
      releasePlunger,
      step,
      draw,
      gapAtX,
      closestOnSegment,
      collideSegment,
      collideCircle,
      INITIAL_TOTAL_SCORE,
      INITIAL_SCORE,
      INITIAL_BET,
      MAX_BET,
      START_FLASH_INTERVAL,
      START_FLASH_TOTAL,
      BET_HOLD_DELAY,
      BET_HOLD_INTERVAL,
      BET_HOLD_ACCEL,
      BET_HOLD_MIN_INTERVAL,
      MULTIPLIER_VALUES,
      MULTIPLIER_BOTTOM_COUNTS,
      W,
      H,
      VIEW_H,
      TOP_TRAY_H,
      BOARD_TOP_GAP,
      BOARD_TOP_LOCAL,
      BOARD_OFFSET_Y,
      TOP_WALL_STROKE,
      TOP_WALL_HALF_STROKE,
      TOP_BOX_COUNT,
      TOP_BOX_GAP,
      TOP_BOX_WIDTH,
      TOP_BOX_MIDDLE_WIDTH,
      TOP_BOX_WIDTHS,
      TOP_BOX_HEIGHT,
      TOP_BOX_SIDE_HEIGHT,
      TOP_BOX_MIDDLE_HEIGHT,
      TOP_BOX_HEIGHTS,
      TOP_BOX_RADIUS,
      TOP_BOX_Y,
      TOP_BOX_XS,
      TOP_BOX_LOWER_GAP,
      TOP_BOX_LOWER_X,
      TOP_BOX_LOWER_Y,
      TOP_BOX_LOWER_WIDTH,
      TOP_BOX_CAPTION_FONT_SIZE,
      TOP_BOX_CAPTION_GAP,
      TOP_BOX_CAPTIONS,
      TOP_BOX_CAPTION_XS,
      TOP_BOX_CAPTION_YS,
      TOP_BOX_INNER_COUNT,
      TOP_BOX_INNER_WIDTH,
      TOP_BOX_INNER_HEIGHT,
      TOP_BOX_INNER_GAP,
      TOP_BOX_INNER_RADIUS,
      TOP_BOX_INNER_INSET,
      TOP_BOX_INNER_Y,
      TOP_BOX_INNER_XS,
      TOP_BOX_BADGE_LABELS,
      TOP_BOX_BADGE_RADIUS,
      TOP_BOX_BADGE_Y,
      TOP_BOX_LABEL_Y,
      TOP_BOX_BADGE_FONT_SIZE,
      TOP_BOX_LCD_VALUES,
      TOP_BOX_LCD_COUNTS,
      TOP_BOX_LCD_GAP,
      TOP_BOX_LCD_WIDTH,
      TOP_BOX_LCD_WIDTHS,
      TOP_BOX_LCD_HEIGHT,
      TOP_BOX_LCD_Y,
      TOP_BOX_LCD_LOWER_Y,
      TOP_BOX_LCD_STARTS,
      TOP_BOX_LCD_YS,
      TOP_BOX_LCD_SEGMENT_THICKNESSES,
      SEVEN_SEGMENT_DIGITS,
      GRAVITY,
      MAX_SPEED,
      SUBSTEPS,
      BALL_D,
      BALL_R,
      GAP_COUNT,
      GAP_WIDTH,
      GAP_WIDTH_RATIO,
      BOTTOM_GAP_GUIDE_INSET,
      BOTTOM_GAP_GUIDE_Y,
      BOTTOM_GAP_GUIDE_HEIGHT,
      BOTTOM_GAP_RING_RADIUS,
      BOTTOM_GAP_RING_Y,
      BOTTOM_PLATE_THICKNESS,
      BOTTOM_PLATE_HALF,
      BOTTOM_PLATE_TOP_Y,
      BOTTOM_PLATE_TIP_Y,
      BOTTOM_PLATE_SEGMENTS,
      GAP_SEAT_SPRING,
      GAP_SEAT_DAMPING,
      GAP_SEAT_CAPTURE_DISTANCE,
      GAP_SEAT_CAPTURE_SPEED,
      PEG_DIAMETER,
      PEG_R,
      PEG_DIAMETER_RATIO,
      PEG_PITCH,
      PEG_ROW_STEP,
      PEG_ROW_INTERVALS,
      PEG_Y,
      TOP_PEG_Y,
      DROP_Y,
      PLUNGE_X,
      PLUNGE_Y,
      TABLE_LEFT,
      TABLE_RIGHT,
      LANE_RIGHT,
      LANE_TOP_Y,
      LANE_EXIT_Y,
      LANE_BOTTOM_Y,
      TOP_WALL_Y,
      DEFLECTOR_TOP_X,
      TOP_PEG_OFFSET_RATIO,
      DIVIDER_THICKNESS_RATIO,
      DIVIDER_CHAMFER_X_RATIO,
      DIVIDER_CHAMFER_Y_RATIO,
      TOP_CORNER_RADIUS,
      TOP_CORNER_ARC_STEPS,
      TOP_LEFT_ARC,
      TOP_RIGHT_ARC,
      DEFLECTOR_LENGTH,
      roundCorner,
      DIVIDER_LEFT,
      DIVIDER_RIGHT,
      DIVIDER_CHAMFER_X,
      DIVIDER_CHAMFER_Y_SIZE,
      DIVIDER_CHAMFER_Y,
      DIVIDER_SEGMENTS,
      FULL_CHARGE_SECONDS,
      MAX_CHARGE_SECONDS,
      LAUNCH_BASE_SPEED,
      LAUNCH_POWER_SPEED,
      WALL_E,
      PEG_E,
      WALLS,
      GAPS,
      PEG_ROWS,
      TOP_PEGS,
      PEGS,
      ALL_PEGS,
      GapDropOverlay,
    };
    return module.exports;
  },
});

/* Headless regression tests for the gap-drop physics kernel.
 * Run with plain Node (no dependencies): node test/physics.test.cjs
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const clientFile = path.join(__dirname, "..", "client.js");
let definition;
const ReactStub = {
  createElement() { return {}; },
  useState() {},
  useRef() {},
  useEffect() {},
};
const sandbox = {
  window: { __ModuleLoader__: { load(def) { definition = def; } } },
  console,
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(clientFile, "utf8"), sandbox, { filename: "client.js" });

assert.ok(definition, "client.js should call __ModuleLoader__.load");
assert.equal(definition.id, "dsh-gap-drop-pinball");
const exported = definition.factory((name) => {
  if (name === "react") return ReactStub;
  throw new Error("Unexpected require: " + name);
});
const G = exported.__internals;
assert.ok(G, "__internals should be exported");
assert.equal(exported.name, "dsh-gap-drop-pinball");
assert.deepEqual(Array.from(exported.inject), ["slots"]);
assert.equal(typeof exported.apply, "function");

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS " + name);
  } catch (error) {
    failures.push(name);
    console.error("  FAIL " + name);
    console.error(error && error.stack ? error.stack : error);
  }
}
function near(actual, expected, eps, label) {
  assert.ok(Math.abs(actual - expected) <= eps,
    (label || "value") + ": " + actual + " != " + expected + " (±" + eps + ")");
}
function stepN(s, seconds, dt = 1 / 60) {
  const n = Math.ceil(seconds / dt);
  for (let i = 0; i < n; i++) G.step(s, dt);
}
function playPower(power, maxSeconds = 20, dt = 1 / 60) {
  const s = G.createGame();
  s.plunger.charge = power * G.FULL_CHARGE_SECONDS;
  s.plunger.held = true;
  assert.equal(G.releasePlunger(s), true, "release should launch");
  let t = 0;
  let minY = s.ball.y;
  let topGap = -1;
  let entered = false;
  let wasAboveRow = true;
  const topPassY = G.TOP_PEG_Y + G.PEG_R + G.BALL_R;
  while (t < maxSeconds && s.phase === "flying") {
    G.step(s, dt);
    t += dt;
    if (s.ball) {
      minY = Math.min(minY, s.ball.y);
      if (!entered && s.ball.x < G.TABLE_RIGHT - G.BALL_R) entered = true;
      if (entered && s.ball.x <= G.TABLE_RIGHT) {
        const belowRow = s.ball.y >= topPassY;
        if (belowRow && wasAboveRow && topGap < 0) topGap = G.gapAtX(s.ball.x);
        wasAboveRow = !belowRow;
      }
    }
  }
  return { s, t, minY, topGap };
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* --------------------------------------------------------------- geometry */

test("geometry: bottom has exactly 12 gaps and 11 separator circles", () => {
  assert.equal(G.GAP_COUNT, 12);
  assert.equal(G.GAPS.length, 12);
  assert.equal(G.PEGS.length, 11);
});

test("geometry: gap width is 1.5 ball diameters and separator diameter is 0.1d", () => {
  near(G.GAP_WIDTH, G.BALL_D * 1.5, 1e-9, "gap width");
  near(G.PEG_DIAMETER, G.BALL_D * 0.1, 1e-9, "peg diameter");
  near(G.PEGS[0].r * 2, G.BALL_D / 10, 1e-9, "peg radius relation");
  for (const g of G.GAPS) near(g.x2 - g.x1, G.GAP_WIDTH, 1e-9, "per-gap width");
});

test("geometry: gaps are evenly spaced and enclosed only by walls and separator circles", () => {
  for (let i = 0; i < G.GAPS.length; i++) {
    const g = G.GAPS[i];
    near(g.cx, (g.x1 + g.x2) / 2, 1e-9, "gap center");
    if (i > 0) {
      const prev = G.GAPS[i - 1];
      near(g.x1 - prev.x2, G.PEG_DIAMETER, 1e-9, "separator fills gap between slots");
      near(g.cx - prev.cx, G.GAP_WIDTH + G.PEG_DIAMETER, 1e-9, "uniform pitch");
    }
  }
  near(G.GAPS[0].x1, G.TABLE_LEFT, 1e-9, "first gap starts at left wall");
  near(G.GAPS[11].x2, G.TABLE_RIGHT, 1e-9, "last gap ends at divider");
  for (let i = 0; i < G.GAPS.length - 1; i++) {
    const p = G.PEGS[i];
    near(p.x, (G.GAPS[i].x2 + G.GAPS[i + 1].x1) / 2, 1e-9, "peg centered between gaps");
    near(p.y, G.PEG_Y, 1e-9, "peg row y");
    near(p.r, G.PEG_R, 1e-9, "peg radius");
  }
});

test("each bottom gap has one diameter-d circular frame shifted d below the guide center", () => {
  assert.equal(G.GAPS.length, 12);
  assert.ok(G.BOTTOM_GAP_RING_RADIUS > 0);
  near(G.BOTTOM_GAP_RING_RADIUS, G.BALL_D / 2, 1e-9, "bottom ring diameter is d");
  near(G.BOTTOM_GAP_RING_Y,
    G.BOTTOM_GAP_GUIDE_Y + G.BOTTOM_GAP_GUIDE_HEIGHT / 2 + G.BALL_D, 1e-9,
    "bottom ring center is shifted down by d");
  assert.ok(G.BOTTOM_GAP_RING_Y + G.BOTTOM_GAP_RING_RADIUS <= G.H + 1e-9,
    "bottom ring still fits inside the canvas");
  for (const g of G.GAPS) {
    const guideLeft = g.x1 + G.BOTTOM_GAP_GUIDE_INSET;
    const guideRight = g.x2 - G.BOTTOM_GAP_GUIDE_INSET;
    assert.ok(g.cx - G.BOTTOM_GAP_RING_RADIUS >= guideLeft - 1e-9,
      "ring stays inside the guide horizontally");
    assert.ok(g.cx + G.BOTTOM_GAP_RING_RADIUS <= guideRight + 1e-9,
      "ring stays inside the guide horizontally");
    assert.ok(G.BOTTOM_GAP_GUIDE_Y > G.PEG_Y, "guide sits below the bottom separator row");
  }
});

test("geometry: rows between top and bottom form a filled equilateral triangular lattice", () => {
  assert.equal(G.LANE_EXIT_Y, 96);
  assert.equal(G.TOP_PEGS.length, 11);
  assert.equal(G.PEGS.length, 11);
  assert.equal(G.PEG_ROW_INTERVALS, 10);
  assert.equal(G.PEG_ROWS.length, 11);
  assert.equal(G.ALL_PEGS.length, 126);
  assert.equal(G.TOP_PEG_OFFSET_RATIO, 0.72);
  near(G.TOP_PEG_Y, G.LANE_EXIT_Y + G.BALL_D * G.TOP_PEG_OFFSET_RATIO, 1e-9, "top row is 0.72d below lane exit");
  near(G.PEG_PITCH, G.GAP_WIDTH + G.PEG_DIAMETER, 1e-9, "peg pitch is one gap plus one peg diameter");
  near(G.PEG_ROW_STEP, Math.sqrt(3) / 2 * G.PEG_PITCH, 1e-9, "vertical row step is sqrt(3)/2 * pitch");
  near(G.PEG_Y, G.TOP_PEG_Y + G.PEG_ROW_INTERVALS * G.PEG_ROW_STEP, 1e-9, "adapted bottom row y");
  assert.ok(G.TOP_PEG_Y < G.PEG_Y, "top row is above the bottom row");
  assert.equal(G.H, Math.ceil(G.LANE_BOTTOM_Y + 30), "board height adapts to the 11-row lattice");
  near(G.LANE_BOTTOM_Y, G.PEG_Y + 24, 1e-9, "lane bottom follows the adapted bottom row");
  near(G.PLUNGE_Y, G.PEG_Y - 13.2, 1e-9, "plunger y follows the adapted bottom row");
  near(G.DROP_Y, G.PEG_Y + G.PEG_R + G.BALL_R, 1e-9, "drop line follows the adapted bottom row");
  assert.ok(G.H < 500, "11-row board is shorter than the old 640px board");

  const seen = new Set();
  for (let i = 0; i < G.TOP_PEGS.length; i++) {
    const t = G.TOP_PEGS[i];
    const b = G.PEGS[i];
    near(t.x, b.x, 1e-9, "top peg x mirrors bottom peg x");
    near(t.y, G.TOP_PEG_Y, 1e-9, "top row y");
    near(t.r * 2, G.BALL_D / 10, 1e-9, "top peg diameter is 0.1d");
    assert.equal(t.row, "top");
    near(b.y, G.PEG_Y, 1e-9, "bottom row y");
    near(b.r * 2, G.BALL_D / 10, 1e-9, "bottom peg diameter is 0.1d");
    assert.equal(b.row, "bottom");
    assert.notEqual(t.flashIndex, b.flashIndex);
  }

  let total = 0;
  for (let rowIndex = 0; rowIndex < G.PEG_ROWS.length; rowIndex++) {
    const row = G.PEG_ROWS[rowIndex];
    const evenRow = rowIndex % 2 === 0;
    assert.equal(row.length, evenRow ? 11 : 12, "even rows hold 11 pegs, shifted rows hold 12");
    total += row.length;
    const expectedY = G.TOP_PEG_Y + rowIndex * G.PEG_ROW_STEP;
    for (const p of row) {
      near(p.y, expectedY, 1e-9, "row y");
      near(p.r * 2, G.BALL_D / 10, 1e-9, "lattice peg diameter is 0.1d");
      assert.equal(p.rowIndex, rowIndex);
      assert.equal(seen.has(p.flashIndex), false, "flash slot is unique");
      seen.add(p.flashIndex);
    }
    if (!evenRow) {
      const above = G.PEG_ROWS[rowIndex - 1];
      for (let i = 0; i < row.length; i++) {
        near(row[i].x, G.GAPS[i].cx, 1e-9, "shifted peg lies at a gap center");
        if (i > 0) {
          near(Math.abs(row[i].x - above[i - 1].x), G.PEG_PITCH / 2, 1e-9, "left horizontal offset is half the peg pitch");
          near(Math.hypot(row[i].x - above[i - 1].x, row[i].y - above[i - 1].y), G.PEG_PITCH, 1e-9, "left edge of equilateral triangle");
        }
        if (i < above.length) {
          near(Math.abs(row[i].x - above[i].x), G.PEG_PITCH / 2, 1e-9, "right horizontal offset is half the peg pitch");
          near(Math.hypot(row[i].x - above[i].x, row[i].y - above[i].y), G.PEG_PITCH, 1e-9, "right edge of equilateral triangle");
        }
      }
      near(row[0].x, G.GAPS[0].cx, 1e-9, "odd rows include the left edge peg");
      near(row[row.length - 1].x, G.GAPS[G.GAPS.length - 1].cx, 1e-9, "odd rows include the right edge peg");
      const leftWallGap = row[0].x - row[0].r - G.TABLE_LEFT;
      const rightWallGap = G.DIVIDER_LEFT - (row[row.length - 1].x + row[row.length - 1].r);
      assert.ok(leftWallGap < G.BALL_D, "left edge peg leaves a sub-ball wall-side pocket, got " + leftWallGap);
      assert.ok(rightWallGap < G.BALL_D, "right edge peg leaves a sub-ball wall-side pocket, got " + rightWallGap);
    }
  }
  assert.equal(total, 126);
  assert.equal(seen.size, 126, "each of the 126 separators has its own flash slot");
});

test("top dashboard: enlarged middle multiplier frame beside equal side LCD frames", () => {
  assert.equal(G.TOP_BOX_COUNT, 3);
  assert.equal(G.TOP_BOX_XS.length, 3);
  assert.ok(G.TOP_BOX_MIDDLE_WIDTH > G.TOP_BOX_WIDTH, "multiplier frame is wider than the side frames");
  near(G.TOP_BOX_MIDDLE_WIDTH, 148 * 0.9, 1e-9, "multiplier frame is 10% narrower than its previous 148px width");
  near(G.TOP_BOX_SIDE_HEIGHT, G.TOP_BOX_MIDDLE_HEIGHT, 1e-9,
    "total and score frames match the multiplier frame height");
  near(G.TOP_BOX_WIDTHS[0], G.TOP_BOX_WIDTH, 1e-9);
  near(G.TOP_BOX_WIDTHS[1], G.TOP_BOX_MIDDLE_WIDTH, 1e-9);
  near(G.TOP_BOX_WIDTHS[2], G.TOP_BOX_WIDTH, 1e-9);
  near(G.TOP_BOX_HEIGHTS[0], G.TOP_BOX_SIDE_HEIGHT, 1e-9);
  near(G.TOP_BOX_HEIGHTS[1], G.TOP_BOX_MIDDLE_HEIGHT, 1e-9);
  near(G.TOP_BOX_HEIGHTS[2], G.TOP_BOX_SIDE_HEIGHT, 1e-9);
  near(G.TOP_BOX_HEIGHT, G.TOP_BOX_SIDE_HEIGHT, 1e-9);
  let rowRight = G.TOP_BOX_XS[0];
  for (let i = 0; i < G.TOP_BOX_COUNT; i++) {
    assert.ok(G.TOP_BOX_XS[i] >= G.TABLE_LEFT && G.TOP_BOX_XS[i] + G.TOP_BOX_WIDTHS[i] <= G.LANE_RIGHT);
    if (i > 0) near(G.TOP_BOX_XS[i], rowRight + G.TOP_BOX_GAP, 1e-9, "top frame gap");
    rowRight = G.TOP_BOX_XS[i] + G.TOP_BOX_WIDTHS[i];
  }
  near(G.TOP_BOX_XS[0], G.TABLE_LEFT, 1e-9, "first frame aligns with the left board edge");
  near(rowRight, G.LANE_RIGHT, 1e-9, "last frame aligns with the right lane edge");
  near(G.TOP_BOX_MIDDLE_HEIGHT, G.TOP_BOX_INNER_HEIGHT + 2 * G.TOP_BOX_INNER_INSET, 1e-9,
    "multiplier frame height gives equal top/bottom and left/right inner gaps");
  near(G.TOP_BOX_RADIUS, G.BALL_D / 2, 1e-9, "frame corner radius is d/2");
  assert.ok(G.TOP_BOX_Y >= 0 && G.TOP_BOX_Y + G.TOP_BOX_MIDDLE_HEIGHT <= G.TOP_TRAY_H,
    "frames stay in the tray above the board top");
  near(G.TOP_TRAY_H, G.TOP_BOX_LOWER_Y + G.TOP_BOX_SIDE_HEIGHT + G.BOARD_TOP_GAP, 1e-9,
    "tray ends BOARD_TOP_GAP below the lower frame");
  near(G.VIEW_H, G.H + G.BOARD_OFFSET_Y, 1e-9, "view adds the board offset above the board");
});

test("four top frames are captioned 总分, 倍率, 得分, 投注 and the fourth LCD sits below the middle", () => {
  assert.deepEqual(Array.from(G.TOP_BOX_CAPTIONS), ["总分", "倍率", "得分", "投注"]);
  assert.equal(G.TOP_BOX_CAPTIONS.length, 4);
  assert.equal(G.TOP_BOX_CAPTION_XS.length, 4);
  assert.equal(G.TOP_BOX_CAPTION_YS.length, 4);
  for (let i = 0; i < 3; i++) {
    near(G.TOP_BOX_CAPTION_XS[i], G.TOP_BOX_XS[i] + G.TOP_BOX_WIDTHS[i] / 2, 1e-9,
      "top caption is horizontally centered on its frame");
    assert.ok(G.TOP_BOX_CAPTION_YS[i] < G.TOP_BOX_Y && G.TOP_BOX_CAPTION_YS[i] > 0,
      "caption is above the top frame");
  }
  near(G.TOP_BOX_LOWER_X + G.TOP_BOX_LOWER_WIDTH / 2,
    G.TOP_BOX_XS[1] + G.TOP_BOX_MIDDLE_WIDTH / 2, 1e-9,
    "fourth frame is centered under the middle top frame");
  near(G.TOP_BOX_LOWER_WIDTH,
    2 * G.TOP_BOX_LCD_WIDTH + G.TOP_BOX_LCD_GAP + 2 * G.TOP_BOX_INNER_INSET, 1e-9,
    "bet frame width adapts to two same-size digits");
  near(G.TOP_BOX_LOWER_Y, G.TOP_BOX_Y + G.TOP_BOX_MIDDLE_HEIGHT + G.TOP_BOX_LOWER_GAP, 1e-9,
    "fourth frame is below the top row");
  near(G.TOP_BOX_CAPTION_XS[3], G.TOP_BOX_LOWER_X + G.TOP_BOX_LOWER_WIDTH / 2, 1e-9,
    "投注 caption is centered on the lower frame");
  near(G.TOP_BOX_CAPTION_XS[3], G.TOP_BOX_CAPTION_XS[1], 1e-9,
    "lower caption is horizontally centered under the middle frame");
  assert.ok(G.TOP_BOX_CAPTION_YS[3] > G.TOP_BOX_Y + G.TOP_BOX_MIDDLE_HEIGHT
    && G.TOP_BOX_CAPTION_YS[3] < G.TOP_BOX_LOWER_Y, "投注 caption is above the lower frame");
  near(G.TOP_BOX_LOWER_Y + G.TOP_BOX_SIDE_HEIGHT, G.TOP_TRAY_H - G.BOARD_TOP_GAP, 1e-9,
    "lower frame ends BOARD_TOP_GAP above the board top");
});

test("board top wall sits about one 投注 caption gap below the bet frame", () => {
  /* The caption uses a 12px font with a middle anchor 10px above the frame: its
     glyph bottom is about 6px below that anchor, leaving a roughly 4px visual gap. */
  near(G.BOARD_TOP_GAP, G.TOP_BOX_CAPTION_GAP - G.TOP_BOX_CAPTION_FONT_SIZE / 2, 1e-9,
    "board gap mirrors the caption's glyph gap");
  near(G.BOARD_TOP_GAP, 4, 1e-9, "board top gap is 4px");
  const betBottom = G.TOP_BOX_LOWER_Y + G.TOP_BOX_SIDE_HEIGHT;
  near(G.TOP_TRAY_H - betBottom, G.BOARD_TOP_GAP, 1e-9,
    "bet frame bottom to board top equals the caption gap");
  near(G.TOP_TRAY_H, G.BOARD_OFFSET_Y + G.BOARD_TOP_LOCAL, 1e-9,
    "board top wall outer edge is at TOP_TRAY_H after the draw offset");
  near(G.BOARD_TOP_LOCAL, G.TOP_WALL_Y - G.TOP_WALL_STROKE / 2, 1e-9,
    "board starts at the top wall's outer stroke edge");
  assert.ok(G.TOP_BOX_CAPTION_YS[3] + G.TOP_BOX_CAPTION_FONT_SIZE / 2
    < G.TOP_BOX_LOWER_Y, "the caption glyph sits above the bet frame");
  assert.ok(G.TOP_TRAY_H > G.TOP_BOX_LOWER_Y + G.TOP_BOX_SIDE_HEIGHT,
    "the board top remains just below the bet frame");
});

test("draw: the board layer starts at the top wall edge with no empty header band", () => {
  const boardCalls = [];
  let ty = 0;
  const stack = [];
  const ctx = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "",
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
  const noop = () => {};
  for (const name of [
    "clearRect", "strokeRect", "beginPath", "lineTo", "quadraticCurveTo", "bezierCurveTo",
    "closePath", "fill", "stroke", "setLineDash", "clip", "rect", "fillText",
  ]) ctx[name] = noop;
  ctx.setTransform = () => { ty = 0; };
  ctx.save = () => { stack.push(ty); };
  ctx.restore = () => { ty = stack.pop(); };
  ctx.translate = (x, y) => { ty += y; };
  ctx.fillRect = (x, y, w, h) => {
    if (Math.abs(ty - G.BOARD_OFFSET_Y) < 1e-9) boardCalls.push({ op: "fillRect", y, h });
  };
  ctx.moveTo = (x, y) => {
    if (Math.abs(ty - G.BOARD_OFFSET_Y) < 1e-9) boardCalls.push({ op: "moveTo", y });
  };
  ctx.arc = (x, y) => {
    if (Math.abs(ty - G.BOARD_OFFSET_Y) < 1e-9) boardCalls.push({ op: "arc", y });
  };
  G.draw(ctx, G.createGame());
  assert.ok(boardCalls.length > 0, "board layer should draw");
  const background = boardCalls.find((call) => call.op === "fillRect" && call.h > 100);
  assert.ok(background, "board background is drawn in the board layer");
  near(G.BOARD_OFFSET_Y + background.y, G.TOP_TRAY_H, 1e-9,
    "board background begins at the top wall outer edge");
  let minY = Infinity;
  for (const call of boardCalls) minY = Math.min(minY, G.BOARD_OFFSET_Y + call.y);
  near(minY, G.TOP_TRAY_H, 1e-9,
    "no board paint is placed above the top wall edge");
});

test("five evenly spaced rounded frames sit inside the middle top frame", () => {
  const outerX = G.TOP_BOX_XS[1];
  const outerRight = outerX + G.TOP_BOX_MIDDLE_WIDTH;
  assert.equal(G.TOP_BOX_INNER_COUNT, 5);
  assert.equal(G.TOP_BOX_INNER_XS.length, 5);
  assert.ok(G.TOP_BOX_INNER_WIDTH > 0 && G.TOP_BOX_INNER_HEIGHT > 0);
  near(G.TOP_BOX_INNER_RADIUS, G.TOP_BOX_RADIUS / 2, 1e-9, "inner corner radius is d/4");
  near(G.TOP_BOX_INNER_Y, G.TOP_BOX_Y + G.TOP_BOX_INNER_INSET, 1e-9,
    "top inner gap equals the horizontal inset");
  near((G.TOP_BOX_Y + G.TOP_BOX_MIDDLE_HEIGHT) - (G.TOP_BOX_INNER_Y + G.TOP_BOX_INNER_HEIGHT),
    G.TOP_BOX_INNER_INSET, 1e-9, "bottom inner gap equals the horizontal inset");
  for (let i = 0; i < G.TOP_BOX_INNER_XS.length; i++) {
    const x = G.TOP_BOX_INNER_XS[i];
    near(x, G.TOP_BOX_INNER_XS[0] + i * (G.TOP_BOX_INNER_WIDTH + G.TOP_BOX_INNER_GAP), 1e-9,
      "inner frames use a uniform horizontal pitch");
    assert.ok(x >= outerX && x + G.TOP_BOX_INNER_WIDTH <= outerRight,
      "inner frame stays inside the middle outer frame");
    assert.ok(G.TOP_BOX_INNER_Y >= G.TOP_BOX_Y
      && G.TOP_BOX_INNER_Y + G.TOP_BOX_INNER_HEIGHT <= G.TOP_BOX_Y + G.TOP_BOX_MIDDLE_HEIGHT);
  }
  near(G.TOP_BOX_INNER_XS[0] - outerX,
    outerRight - (G.TOP_BOX_INNER_XS[4] + G.TOP_BOX_INNER_WIDTH), 1e-9,
    "left and right inner margins are equal");
  assert.ok(G.TOP_BOX_INNER_GAP > 0);
  assert.ok(G.TOP_BOX_INNER_RADIUS <= G.TOP_BOX_INNER_WIDTH / 2);
});

test("each inner frame gets an upper circular frame and lower labels 2, 4, 6, 8, 10", () => {
  assert.deepEqual(Array.from(G.TOP_BOX_BADGE_LABELS), ["2", "4", "6", "8", "10"]);
  assert.equal(G.TOP_BOX_BADGE_LABELS.length, G.TOP_BOX_INNER_COUNT);
  near(G.TOP_BOX_BADGE_RADIUS, G.BALL_D / 2, 1e-9, "small circular frames have diameter about d");
  near(G.TOP_BOX_BADGE_FONT_SIZE, 9 * 1.5, 1e-9, "multiplier digits are 50% larger than 9px");
  const midY = G.TOP_BOX_INNER_Y + G.TOP_BOX_INNER_HEIGHT / 2;
  assert.ok(G.TOP_BOX_BADGE_Y - G.TOP_BOX_BADGE_RADIUS > G.TOP_BOX_INNER_Y,
    "circle frame stays inside the upper part of the inner frame");
  assert.ok(G.TOP_BOX_BADGE_Y + G.TOP_BOX_BADGE_RADIUS < midY,
    "circle frame is in the upper half");
  assert.ok(G.TOP_BOX_BADGE_Y + G.TOP_BOX_BADGE_RADIUS < G.TOP_BOX_LABEL_Y,
    "label sits below the circle frame");
  assert.ok(G.TOP_BOX_LABEL_Y > midY, "label is in the lower part");
  assert.ok(G.TOP_BOX_LABEL_Y < G.TOP_BOX_INNER_Y + G.TOP_BOX_INNER_HEIGHT);
  for (let i = 0; i < G.TOP_BOX_INNER_XS.length; i++) {
    const cx = G.TOP_BOX_INNER_XS[i] + G.TOP_BOX_INNER_WIDTH / 2;
    assert.ok(cx - G.TOP_BOX_BADGE_RADIUS >= G.TOP_BOX_INNER_XS[i]);
    assert.ok(cx + G.TOP_BOX_BADGE_RADIUS <= G.TOP_BOX_INNER_XS[i] + G.TOP_BOX_INNER_WIDTH);
  }
});

test("a lit multiplier still draws its number in visible neon accent below the circle", () => {
  const s = G.createGame();
  s.litMultiplier = 2; /* multiplier value 6 */
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "",
    textBaseline: "",
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
  const names = [
    "setTransform", "clearRect", "fillRect", "strokeRect", "beginPath", "moveTo", "lineTo",
    "quadraticCurveTo", "bezierCurveTo", "arc", "closePath", "fill", "stroke", "translate",
    "setLineDash", "clip", "rect",
  ];
  for (const name of names) ctx[name] = () => {};
  const saveStack = [];
  ctx.save = () => { saveStack.push(ctx.fillStyle); };
  ctx.restore = () => { ctx.fillStyle = saveStack.pop(); };
  const drawnLabels = [];
  ctx.fillText = (text, x, y) => {
    if (String(text) === "6" && Math.abs(y - G.TOP_BOX_LABEL_Y) < 1e-9) {
      drawnLabels.push({ text: String(text), color: ctx.fillStyle });
    }
  };
  G.draw(ctx, s);
  assert.equal(drawnLabels.length, 1, "the lit multiplier's lower label is still drawn");
  assert.equal(drawnLabels[0].color, "#ff2d95", "the lit label uses the neon accent color");
});

test("old GAP DROP header, peg captions, and gap-number result text are not drawn on canvas", () => {
  const ctx = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "",
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
  const names = [
    "setTransform", "clearRect", "fillRect", "strokeRect", "beginPath", "moveTo", "lineTo",
    "quadraticCurveTo", "bezierCurveTo", "arc", "closePath", "fill", "stroke", "translate",
    "setLineDash", "clip", "rect",
  ];
  for (const name of names) ctx[name] = () => {};
  const saveStack = [];
  ctx.save = () => saveStack.push(ctx.fillStyle);
  ctx.restore = () => { ctx.fillStyle = saveStack.pop(); };
  const texts = [];
  ctx.fillText = (text) => texts.push(String(text));
  G.draw(ctx, G.createGame());
  const dropped = G.createGame();
  dropped.phase = "dropped";
  dropped.dropGap = 4;
  G.draw(ctx, dropped);
  const joined = texts.join("|");
  assert.ok(!joined.includes("GAP DROP"), "GAP DROP header removed");
  assert.ok(!joined.includes("ROWS · 12 GAPS"), "row/gap header removed");
  assert.ok(!joined.includes("上排隔圆"), "top-row peg caption removed");
  assert.ok(!joined.includes("下排隔圆"), "bottom-row peg caption removed");
  assert.ok(!joined.includes("号间隙"), "gap-number result text removed");
});

test("a settled drop no longer paints an accent dashed highlight on its gap guide", () => {
  const dashes = [];
  let pendingDash = false;
  const ctx = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "",
    measureText: (text) => ({ width: String(text).length * 6 }),
  };
  const names = [
    "setTransform", "clearRect", "fillRect", "strokeRect", "beginPath", "moveTo", "lineTo",
    "quadraticCurveTo", "bezierCurveTo", "arc", "closePath", "fill", "translate",
    "clip", "rect", "save", "restore", "fillText",
  ];
  for (const name of names) ctx[name] = () => {};
  ctx.setLineDash = (dash) => { pendingDash = Array.isArray(dash) && dash.some((v) => v !== 0); };
  ctx.stroke = () => {
    if (pendingDash) dashes.push(ctx.strokeStyle);
    pendingDash = false;
  };
  G.draw(ctx, G.createGame());
  const idleDashes = dashes.slice();
  dashes.length = 0;
  const dropped = G.createGame();
  dropped.phase = "dropped";
  dropped.dropGap = 4;
  dropped.ball = {
    x: G.GAPS[4].cx, y: G.BOTTOM_GAP_RING_Y, vx: 0, vy: 0, r: G.BALL_R,
  };
  G.draw(ctx, dropped);
  assert.equal(idleDashes.length, 12, "all twelve gap guides use the idle dashed outline");
  assert.deepEqual(dashes, idleDashes, "the settled gap keeps the same outline as every other gap");
  assert.ok(!dashes.includes("#ff2d95"), "no accent dashed highlight is drawn after settling");
});

test("bet uses two digits the same size as the side digits, with a narrower frame", () => {
  assert.equal(G.TOP_BOX_LCD_VALUES.length, 3);
  assert.deepEqual(Array.from(G.TOP_BOX_LCD_VALUES), ["0099", "0000", "00"]);
  assert.deepEqual(Array.from(G.TOP_BOX_LCD_COUNTS), [4, 4, 2]);
  assert.equal(G.TOP_BOX_LCD_STARTS.length, 3);
  assert.equal(G.TOP_BOX_LCD_YS.length, 3);
  assert.equal(G.TOP_BOX_LCD_WIDTHS.length, 3);
  assert.equal(G.TOP_BOX_LCD_SEGMENT_THICKNESSES.length, 3);
  const sideOuter = [G.TOP_BOX_XS[0], G.TOP_BOX_XS[2], G.TOP_BOX_LOWER_X];
  const outerY = [G.TOP_BOX_Y, G.TOP_BOX_Y, G.TOP_BOX_LOWER_Y];
  const frameWidths = [G.TOP_BOX_WIDTH, G.TOP_BOX_WIDTH, G.TOP_BOX_LOWER_WIDTH];
  for (let side = 0; side < 3; side++) {
    const count = G.TOP_BOX_LCD_COUNTS[side];
    const width = G.TOP_BOX_LCD_WIDTHS[side];
    assert.equal(G.TOP_BOX_LCD_VALUES[side].length, count);
    near(G.TOP_BOX_LCD_STARTS[side], sideOuter[side] + G.TOP_BOX_INNER_INSET, 1e-9,
      "LCD starts at the inner left edge of its frame");
    near(count * width + (count - 1) * G.TOP_BOX_LCD_GAP,
      frameWidths[side] - 2 * G.TOP_BOX_INNER_INSET, 1e-9,
      "digits fill the inner width after the frame and aspect change");
    near(G.TOP_BOX_LCD_YS[side], outerY[side] + G.TOP_BOX_INNER_INSET, 1e-9,
      "LCD starts at the inner top edge of its frame");
    near(G.TOP_BOX_LCD_HEIGHT, G.TOP_BOX_SIDE_HEIGHT - 2 * G.TOP_BOX_INNER_INSET, 1e-9,
      "LCD fills the side-frame inner height");
    assert.ok(G.TOP_BOX_LCD_SEGMENT_THICKNESSES[side] > 0);
    for (let i = 0; i < count; i++) {
      const x = G.TOP_BOX_LCD_STARTS[side] + i * (width + G.TOP_BOX_LCD_GAP);
      assert.ok(x >= sideOuter[side] + G.TOP_BOX_INNER_INSET - 1e-9);
      assert.ok(x + width <= sideOuter[side] + frameWidths[side] - G.TOP_BOX_INNER_INSET + 1e-9);
    }
  }
  near(G.TOP_BOX_LCD_WIDTHS[0], G.TOP_BOX_LCD_WIDTHS[2], 1e-9,
    "bet digits keep the same size as total/score digits");
  assert.ok(G.TOP_BOX_LOWER_WIDTH < G.TOP_BOX_WIDTH,
    "bet frame is narrower than the total/score frame after the digit-count change");
  for (const digit of "0123456789") {
    assert.ok(typeof G.SEVEN_SEGMENT_DIGITS[digit] === "string" && G.SEVEN_SEGMENT_DIGITS[digit].length > 0);
  }
  assert.equal(new Set(G.SEVEN_SEGMENT_DIGITS[8].split("")).size, 7, "8 lights all seven segments");
});

test("initial state: total score 99, score and bet zero, no lit circles", () => {
  const s = G.createGame();
  assert.equal(G.INITIAL_TOTAL_SCORE, 99);
  assert.equal(s.totalScore, 99);
  assert.equal(s.score, 0);
  assert.equal(s.bet, 0);
  assert.equal(s.litMultiplier, -1);
  assert.equal(s.startRunning, false);
  assert.equal(G.canStartRound(s), true);
  assert.equal(G.canBet(s), false);
  assert.equal(G.canLaunch(s), false);
  assert.equal(s.bottomLit.length, G.GAPS.length);
  assert.ok(s.bottomLit.every((value) => value === false));
  for (const key of ["hi", "balls", "mult", "flippers", "bumpers", "targets", "rollovers"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(s, key), false, "unexpected state key: " + key);
  }
  assert.equal(G.formatLcdNumber(s.totalScore, 4), "0099");
  assert.equal(G.formatLcdNumber(s.score, 4), "0000");
  assert.equal(G.formatLcdNumber(s.bet, 2), "00");
});

test("Start is allowed only when totalScore is positive", () => {
  const s = G.createGame();
  s.totalScore = 0;
  let calls = 0;
  assert.equal(G.startLights(s, () => { calls++; return 0; }), false);
  assert.equal(calls, 0);
  assert.equal(s.startRunning, false);
  assert.equal(s.litMultiplier, -1);
  s.totalScore = 1;
  assert.equal(G.startLights(s, () => 0), true);
  assert.equal(s.startRunning, true);
  assert.equal(s.litMultiplier, 0);
});

test("Start lighting switches the lit multiplier every 0.02s", () => {
  assert.equal(G.START_FLASH_INTERVAL, 0.02);
  const values = [0, 0.99, 0.4, 0.6, 0.8];
  let n = 0;
  const rng = () => values[n++ % values.length];
  const s = G.createGame();
  assert.equal(G.startLights(s, rng), true);
  assert.equal(s.litMultiplier, 0, "first random pick");
  G.step(s, 0.019);
  assert.equal(s.litMultiplier, 0, "still within the first 0.02s");
  G.step(s, 0.002);
  assert.equal(s.litMultiplier, 4, "pick at the 0.02s boundary");
  G.step(s, 0.010);
  assert.equal(s.litMultiplier, 4, "held for the next 0.02s window");
  G.step(s, 0.010);
  assert.equal(s.litMultiplier, 2, "next boundary pick at 0.04s");
  G.step(s, 0.02);
  assert.equal(s.litMultiplier, 3, "next boundary pick at 0.06s");
  G.step(s, 0.02);
  assert.equal(s.litMultiplier, 4, "next boundary pick at 0.08s");
});

test("Start ends at 1s, freezes the final multiplier, and lights bottom circles by its value", () => {
  assert.equal(G.START_FLASH_TOTAL, 1);
  assert.deepEqual(Array.from(G.MULTIPLIER_BOTTOM_COUNTS), [4, 3, 2, 1, 1]);
  for (let index = 0; index < G.MULTIPLIER_VALUES.length; index++) {
    const s = G.createGame();
    const rng = () => (index + 0.5) / G.MULTIPLIER_VALUES.length;
    assert.equal(G.startLights(s, rng), true);
    assert.equal(s.litMultiplier, index);
    for (let k = 0; k < 49; k++) G.step(s, 0.02);
    assert.equal(s.startRunning, true, "still running just before 1s");
    assert.equal(s.bottomLit.filter(Boolean).length, 0);
    G.step(s, 0.02);
    assert.equal(s.startRunning, false, "ends exactly at 1s");
    assert.equal(s.startElapsed, G.START_FLASH_TOTAL);
    assert.equal(s.litMultiplier, index, "final multiplier stays lit");
    assert.equal(s.bottomLit.filter(Boolean).length, G.MULTIPLIER_BOTTOM_COUNTS[index]);
    const snapshot = Array.from(s.bottomLit);
    G.step(s, 0.2);
    assert.equal(s.litMultiplier, index, "lit state stays frozen afterwards");
    assert.deepEqual(Array.from(s.bottomLit), snapshot, "bottom lights stay frozen afterwards");
  }
});

test("resetGame restores the initial total and clears multiplier and bottom lights", () => {
  const s = G.createGame();
  s.totalScore = 42;
  s.score = 7;
  s.bet = 2;
  s.litMultiplier = 3;
  s.bottomLit[5] = true;
  s.startRunning = true;
  s.startElapsed = 0.5;
  s.betHold.active = true;
  s.betHold.nextAt = 123;
  s.betPaid = true;
  G.resetGame(s);
  assert.equal(s.totalScore, 99);
  assert.equal(s.score, 0);
  assert.equal(s.bet, 0);
  assert.equal(s.betPaid, false, "reset clears the paid flag");
  assert.equal(s.litMultiplier, -1);
  assert.equal(s.startRunning, false);
  assert.equal(s.startElapsed, 0);
  assert.equal(s.betHold.active, false);
  assert.equal(s.betHold.nextAt, 0);
  assert.ok(s.bottomLit.every((value) => value === false));
});

test("Bet adds one to bet and removes one from total, clamped at zero", () => {
  const s = G.createGame();
  assert.equal(s.betHold.active, false);
  assert.equal(G.placeBet(s, 1), 1);
  assert.equal(s.bet, 1);
  assert.equal(s.totalScore, 98);
  s.totalScore = 1;
  assert.equal(G.placeBet(s, 3), 1, "betting cannot spend more than the remaining total");
  assert.equal(s.bet, 2);
  assert.equal(s.totalScore, 0);
  assert.equal(G.placeBet(s, 1), 0);
  assert.equal(s.bet, 2);
  assert.equal(s.totalScore, 0);
  assert.equal(G.beginBetHold(s), false, "cannot start a hold at zero total");
});

test("holding Bet accelerates accumulation and stops when total reaches zero", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  assert.equal(s.startRunning, false);
  assert.equal(G.canBet(s), true);
  assert.equal(G.beginBetHold(s), true);
  assert.equal(s.bet, 1);
  assert.equal(s.totalScore, 98);
  assert.equal(s.betHold.active, true);
  G.step(s, 0.1);
  assert.equal(s.bet, 1, "no repeat before the initial hold delay");
  for (let i = 0; i < 20 && s.bet === 1; i++) G.step(s, 0.05);
  assert.ok(s.bet > 1, "holding repeats");
  assert.ok(s.betHold.interval < G.BET_HOLD_INTERVAL, "repeat interval accelerates");
  G.endBetHold(s);
  const stoppedBet = s.bet;
  const stoppedTotal = s.totalScore;
  for (let i = 0; i < 20; i++) G.step(s, 0.05);
  assert.equal(s.bet, stoppedBet, "no more bets after release");
  assert.equal(s.totalScore, stoppedTotal);

  assert.equal(G.beginBetHold(s), true);
  for (let i = 0; i < 1000 && s.totalScore > 0; i++) G.step(s, 0.02);
  assert.equal(s.totalScore, 0);
  assert.equal(s.bet, G.INITIAL_TOTAL_SCORE);
  assert.equal(s.betHold.active, false, "hold ends automatically at zero total");
  G.step(s, 0.05);
  assert.equal(s.bet, G.INITIAL_TOTAL_SCORE);
  assert.equal(s.totalScore, 0);
});

test("round flow: Start only once before launch, then Bet, then bet-positive launch", () => {
  const s = G.createGame();
  assert.equal(G.canStartRound(s), true);
  assert.equal(G.canBet(s), false);
  assert.equal(G.canLaunch(s), false);
  assert.equal(G.startLights(s, () => 0.5), true);
  assert.equal(G.canStartRound(s), false, "Start is disabled before this round fires");
  assert.equal(G.startLights(s, () => 0.5), false, "second Start is rejected");
  assert.equal(G.canBet(s), true);
  assert.equal(G.canLaunch(s), false, "zero bet cannot launch");
  assert.equal(G.beginBetHold(s), true);
  G.endBetHold(s);
  assert.equal(s.bet, 1);
  assert.equal(s.totalScore, 98);
  assert.equal(G.canLaunch(s), true);
  assert.equal(G.launchBall(s, 0.5), true);
  assert.equal(G.canStartRound(s), false);
  assert.equal(G.canBet(s), false);
  assert.equal(G.canLaunch(s), false);
});

test("drop scoring uses bet × multiplier only for a lit gap, and the next Start banks it", () => {
  const win = G.createGame();
  win.totalScore = 99;
  win.bet = 7;
  win.litMultiplier = 2; /* multiplier value 6 */
  win.bottomLit = new Array(12).fill(false);
  win.bottomLit[4] = true;
  G.finishDrop(win, { x: G.GAPS[4].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(win.phase, "dropped");
  assert.equal(win.dropGap, 4);
  assert.equal(win.score, 42, "7 × 6");
  assert.equal(G.formatLcdNumber(win.score, 4), "0042");
  assert.equal(G.canStartRound(win), true);
  assert.equal(G.canBet(win), false);
  assert.equal(G.canLaunch(win), false);
  assert.equal(G.startLights(win, () => 0.5), true);
  assert.equal(win.score, 0, "next Start clears score");
  assert.equal(win.totalScore, 141, "99 + 42 banked to total");
  assert.equal(win.phase, "ready");
  assert.equal(win.startRunning, true);
  assert.equal(G.canStartRound(win), false);
  assert.equal(win.bet, 7, "current bet carries to the next round");

  const lose = G.createGame();
  lose.bet = 7;
  lose.litMultiplier = 2;
  lose.bottomLit = new Array(12).fill(false);
  lose.bottomLit[4] = true;
  G.finishDrop(lose, { x: G.GAPS[5].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(lose.score, 0, "landing in an unlit gap scores zero");
});

test("Start remains available to bank a positive score even when total is zero", () => {
  const s = G.createGame();
  s.totalScore = 1;
  s.bet = 1;
  s.litMultiplier = 4; /* multiplier value 10 */
  s.bottomLit = new Array(12).fill(false);
  s.bottomLit[0] = true;
  G.finishDrop(s, { x: G.GAPS[0].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(s.totalScore, 1);
  assert.equal(s.score, 10);
  s.totalScore = 0;
  assert.equal(G.canStartRound(s), true);
  assert.equal(G.startLights(s, () => 0.5), true);
  assert.equal(s.totalScore, 10);
  assert.equal(s.score, 0);
});

test("Bet is capped at 99 and the first press of a new round restarts from zero", () => {
  assert.equal(G.MAX_BET, 99);
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  assert.equal(s.betTouched, false);
  assert.equal(G.stakeBet(s, 4), 4);
  assert.equal(s.bet, 4);
  assert.equal(s.totalScore, 95);
  assert.equal(s.betTouched, true);
  s.bottomLit = new Array(12).fill(false);
  G.finishDrop(s, { x: G.GAPS[11].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(s.score, 0);
  assert.equal(s.gameOver, false);
  assert.equal(G.startLights(s, () => 0.5), true);
  assert.equal(s.bet, 4, "not pressing Bet keeps the previous bet");
  assert.equal(s.betTouched, false, "the new round can restart the bet from zero");
  assert.equal(G.canLaunch(s), true, "previous bet remains launchable without pressing Bet");
  assert.equal(G.stakeBet(s, 1), 1);
  assert.equal(s.bet, 1, "first press restarts from zero then adds one");
  assert.equal(s.totalScore, 94);
  assert.equal(G.stakeBet(s, 1), 1);
  assert.equal(s.bet, 2);

  const cap = G.createGame();
  assert.equal(G.startLights(cap, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(cap, 0.02);
  cap.totalScore = 500;
  assert.equal(G.stakeBet(cap, 1), 1);
  assert.equal(G.placeBet(cap, 200), 98);
  assert.equal(cap.bet, 99, "bet stops at the 99 cap");
  assert.equal(G.stakeBet(cap, 1), 0);
  assert.equal(G.beginBetHold(cap), false);
});

test("carried bet is deducted from total once when charging without a new Bet press", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  assert.equal(s.startRunning, false);
  assert.equal(G.stakeBet(s, 4), 4);
  assert.equal(s.totalScore, 95);
  assert.equal(s.betPaid, true, "Bet-button wager is paid immediately");

  s.bottomLit = new Array(G.GAP_COUNT).fill(false);
  G.finishDrop(s, { x: G.GAPS[0].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(s.score, 0);
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  assert.equal(s.totalScore, 95, "score banked and no extra deduction yet");
  assert.equal(s.bet, 4, "bet carried over");
  assert.equal(s.betTouched, false);
  assert.equal(s.betPaid, false, "carried bet is unpaid until charging");
  assert.equal(G.canLaunch(s), true);

  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 91, "charge press deducts the carried bet");
  assert.equal(s.bet, 4);
  assert.equal(s.betPaid, true);
  G.cancelCharge(s, "测试取消");
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 91, "re-charging in the same round does not deduct twice");
  assert.equal(G.releasePlunger(s), true);
  for (let i = 0; i < 600 && s.phase === "flying"; i++) G.step(s, 1 / 60);
  assert.equal(s.phase, "ready", "zero-power launch returns to the lane");
  assert.equal(s.totalScore, 91, "weak return does not refund or re-deduct the stake");
  assert.equal(s.betPaid, true);
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 91, "re-charging after a weak return does not deduct again");
});

test("a wager already paid through Bet is not deducted again on charge", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  assert.equal(G.stakeBet(s, 4), 4);
  assert.equal(s.totalScore, 95);
  assert.equal(s.betPaid, true);
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 95, "charge does not charge the same bet twice");
  assert.equal(s.bet, 4);
});

test("unaffordable carried bet cannot be charged until a fresh affordable Bet is placed", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  s.totalScore = 3;
  s.bet = 4;
  s.betTouched = false;
  s.betPaid = false;
  assert.equal(G.canLaunch(s), false, "unpaid bet larger than total is not launchable");
  assert.equal(G.launchLabel(G.hudFromState(s)), "总分不足 · 先投注");
  assert.equal(G.armPlunger(s), false, "a charge press is refused");
  assert.equal(s.totalScore, 3);
  assert.equal(s.plunger.held, false);

  assert.equal(G.stakeBet(s, 1), 1, "Bet can still restart from zero");
  assert.equal(s.bet, 1);
  assert.equal(s.totalScore, 2);
  assert.equal(s.betPaid, true);
  assert.equal(G.canLaunch(s), true);
  assert.equal(G.launchLabel(G.hudFromState(s)), "按住蓄力 · 松开发射");
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 2, "no second deduction for Bet-button wager");
});

test("an all-in carried bet stays launchable once charge pays it", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  s.totalScore = 4;
  s.bet = 4;
  s.betTouched = false;
  s.betPaid = false;
  assert.equal(G.canLaunch(s), true);
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 0, "all-in bet is paid from the total");
  assert.equal(s.betPaid, true);
  assert.equal(G.canLaunch(s), true, "a paid all-in bet can still be fired");
});

test("after a carried bet is paid on charge, a Bet press refunds it and restarts from zero", () => {
  const s = G.createGame();
  assert.equal(G.startLights(s, () => 0.5), true);
  for (let i = 0; i < 50; i++) G.step(s, 0.02);
  s.totalScore = 10;
  s.bet = 4;
  s.betTouched = false;
  s.betPaid = false;
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 6, "carried bet paid at charge");
  G.cancelCharge(s, "测试取消");
  assert.equal(G.stakeBet(s, 1), 1);
  assert.equal(s.bet, 1, "paid wager is refunded, zeroed, then the new Bet is added");
  assert.equal(s.totalScore, 9, "10 - 1 after refunding the 4 charge-paid stake");
  assert.equal(G.armPlunger(s), true);
  assert.equal(s.totalScore, 9, "no re-deduction after the new Bet-paid wager");
  assert.equal(s.bet, 1);
});

test("losing the whole stack ends the game; a winning score keeps it alive", () => {
  const s = G.createGame();
  s.totalScore = 0;
  s.bet = 1;
  s.litMultiplier = 2;
  s.bottomLit = new Array(12).fill(false);
  G.finishDrop(s, { x: G.GAPS[0].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(s.score, 0);
  assert.equal(s.gameOver, true);
  assert.equal(G.canStartRound(s), false);
  assert.equal(G.canBet(s), false);
  assert.equal(G.canLaunch(s), false);
  G.resetGame(s);
  assert.equal(s.gameOver, false);
  assert.equal(s.totalScore, 99);
  assert.equal(G.canStartRound(s), true);

  const win = G.createGame();
  win.totalScore = 0;
  win.bet = 1;
  win.litMultiplier = 0;
  win.bottomLit = new Array(12).fill(false);
  win.bottomLit[0] = true;
  G.finishDrop(win, { x: G.GAPS[0].cx, y: G.DROP_Y, r: G.BALL_R });
  assert.equal(win.score, 2);
  assert.equal(win.gameOver, false);
  assert.equal(G.canStartRound(win), true);
});

test("physics constants: gravity/max speed follow the reference, launch speeds fit the shorter lane", () => {
  assert.equal(G.GRAVITY, 1050);
  assert.equal(G.MAX_SPEED, 1500);
  assert.equal(G.LAUNCH_BASE_SPEED, 540);
  assert.equal(G.LAUNCH_POWER_SPEED, 600);
  assert.equal(G.FULL_CHARGE_SECONDS, 1.1);
  assert.equal(G.MAX_CHARGE_SECONDS, 1.15);
  near(G.WALLS[0][4], 0.72, 1e-12, "wall restitution");
  assert.ok(G.SUBSTEPS >= 6, "small pegs need substeps");
});

test("tuned top: wall y=58, guide x=307.6, lane exit y=96, and 16px rounded top corners", () => {
  assert.equal(G.TOP_WALL_Y, 58);
  assert.equal(G.DEFLECTOR_TOP_X, 307.6);
  assert.equal(G.LANE_EXIT_Y, 96);
  assert.equal(G.TOP_CORNER_RADIUS, 16);
  assert.equal(G.TOP_CORNER_ARC_STEPS, 10);
  assert.equal(G.WALLS.length, 4 + 2 * G.TOP_CORNER_ARC_STEPS,
    "four straight walls plus the two 10-segment corner arcs");

  const tl = G.TOP_LEFT_ARC;
  const tr = G.TOP_RIGHT_ARC;
  near(tl.t1[0], G.TABLE_LEFT, 1e-9, "left fillet starts on the left wall x");
  near(tl.t1[1], G.TOP_WALL_Y + G.TOP_CORNER_RADIUS, 1e-9,
    "left fillet starts one radius down the left wall");
  near(tl.t2[0], G.TABLE_LEFT + G.TOP_CORNER_RADIUS, 1e-9,
    "left fillet ends one radius along the top wall");
  near(tl.t2[1], G.TOP_WALL_Y, 1e-9, "left fillet ends on the top wall");
  near(tr.t1[1], G.TOP_WALL_Y, 1e-9, "right fillet starts on the top wall");
  assert.ok(tr.t1[0] < G.DEFLECTOR_TOP_X - 1, "top wall stops short of the sharp guide corner");
  assert.ok(tr.t2[0] > G.DEFLECTOR_TOP_X, "deflector starts beyond the sharp guide corner");
  assert.ok(tr.t2[1] > G.TOP_WALL_Y, "deflector fillet tangent lies below the top wall");

  near(G.WALLS[0][0], tl.t2[0], 1e-9, "top wall starts at the left fillet tangent");
  near(G.WALLS[0][1], G.TOP_WALL_Y, 1e-9, "top wall left y");
  near(G.WALLS[0][2], tr.t1[0], 1e-9, "top wall ends at the right fillet tangent");
  near(G.WALLS[0][3], G.TOP_WALL_Y, 1e-9, "top wall right y");
  near(G.WALLS[1][0], tr.t2[0], 1e-9, "deflector starts at the right fillet tangent");
  near(G.WALLS[1][1], tr.t2[1], 1e-9, "deflector fillet tangent y");
  near(G.WALLS[1][2], G.LANE_RIGHT, 1e-9, "deflector lower endpoint x");
  near(G.WALLS[1][3], G.LANE_EXIT_Y, 1e-9, "deflector lower endpoint stays at lane exit");
  near(G.WALLS[2][1], G.LANE_EXIT_Y, 1e-9, "outer lane wall starts at exit y");
  near(G.WALLS[3][1], tl.t1[1], 1e-9, "left wall starts at the left fillet tangent");
  near(G.WALLS[2][0], G.WALLS[1][2], 1e-9, "outer lane wall joins the deflector without a gap");

  /* Pin the exact right-hand tangency from the corner's interior angle: for
     corner P, directions u=(-1,0) and v=(dx,dy)/|(dx,dy)|, the tangent
     distance is r / tan(theta/2). */
  const deflectorLen = Math.hypot(G.LANE_RIGHT - G.DEFLECTOR_TOP_X, G.LANE_EXIT_Y - G.TOP_WALL_Y);
  const vx = (G.LANE_RIGHT - G.DEFLECTOR_TOP_X) / deflectorLen;
  const vy = (G.LANE_EXIT_Y - G.TOP_WALL_Y) / deflectorLen;
  const interior = Math.acos(-vx);
  const tangentLen = G.TOP_CORNER_RADIUS / Math.tan(interior / 2);
  near(tr.t1[0], G.DEFLECTOR_TOP_X - tangentLen, 1e-9, "right fillet top tangent x");
  near(tr.t1[1], G.TOP_WALL_Y, 1e-9, "right fillet top tangent y");
  near(tr.t2[0], G.DEFLECTOR_TOP_X + vx * tangentLen, 1e-9, "right fillet deflector tangent x");
  near(tr.t2[1], G.TOP_WALL_Y + vy * tangentLen, 1e-9, "right fillet deflector tangent y");

  const filletCases = [
    { arc: tl, cx: G.TABLE_LEFT + G.TOP_CORNER_RADIUS, cy: G.TOP_WALL_Y + G.TOP_CORNER_RADIUS,
      sweep: Math.PI / 2, name: "left" },
    { arc: tr, cx: tr.t1[0], cy: G.TOP_WALL_Y + G.TOP_CORNER_RADIUS,
      sweep: Math.PI - interior, name: "right" },
  ];
  for (const { arc, cx, cy, sweep, name } of filletCases) {
    const points = [arc.t1];
    for (const seg of arc.segments) points.push([seg[2], seg[3]]);
    const minX = Math.min(arc.t1[0], arc.t2[0]);
    const maxX = Math.max(arc.t1[0], arc.t2[0]);
    const minY = Math.min(arc.t1[1], arc.t2[1]);
    const maxY = Math.max(arc.t1[1], arc.t2[1]);
    let prevAngle = null;
    let total = 0;
    for (const p of points) {
      near(Math.hypot(p[0] - cx, p[1] - cy), G.TOP_CORNER_RADIUS, 1e-9,
        name + " fillet vertex lies exactly on the radius");
      assert.ok(p[0] >= minX - 1e-9 && p[0] <= maxX + 1e-9
        && p[1] >= minY - 1e-9 && p[1] <= maxY + 1e-9,
        name + " fillet takes the short arc inside its tangent rectangle");
      const angle = Math.atan2(p[1] - cy, p[0] - cx);
      if (prevAngle !== null) {
        let step = angle - prevAngle;
        while (step > Math.PI) step -= Math.PI * 2;
        while (step < -Math.PI) step += Math.PI * 2;
        total += step;
      }
      prevAngle = angle;
    }
    near(total, sweep, 1e-9, name + " fillet sweeps exactly its interior-corner arc");
  }

  for (const arc of [tl, tr]) {
    let prev = arc.t1;
    let firstChord = 0;
    for (let i = 0; i < arc.segments.length; i++) {
      const seg = arc.segments[i];
      near(seg[0], prev[0], 1e-9, "arc segment joins the previous point x");
      near(seg[1], prev[1], 1e-9, "arc segment joins the previous point y");
      const chord = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
      if (i === 0) firstChord = chord;
      near(chord, firstChord, 1e-9, "arc segments are equal chords");
      near(seg[4], G.WALL_E, 1e-12, "arc segments use the wall restitution");
      prev = [seg[2], seg[3]];
    }
    near(prev[0], arc.t2[0], 1e-9, "arc ends at its second tangent x");
    near(prev[1], arc.t2[1], 1e-9, "arc ends at its second tangent y");
    assert.ok(firstChord > 0);
  }

  const sharp = G.roundCorner(0, 0, 0, 1, 1, 0, 0, 10);
  assert.equal(sharp.segments.length, 0, "radius 0 keeps a sharp corner");
  near(sharp.t1[0], 0, 1e-12);
  near(sharp.t2[1], 0, 1e-12);
});

test("divider is 0.9d wide, has 0.35d top chamfers, and keeps the plunger centered in the lane", () => {
  near(G.DIVIDER_LEFT, G.TABLE_RIGHT, 1e-12, "divider keeps the main-field boundary at x=310");
  assert.equal(G.DIVIDER_THICKNESS_RATIO, 0.9);
  assert.equal(G.DIVIDER_CHAMFER_X_RATIO, 0.35);
  assert.equal(G.DIVIDER_CHAMFER_Y_RATIO, 0.35);
  near(G.DIVIDER_RIGHT - G.DIVIDER_LEFT, G.BALL_D * G.DIVIDER_THICKNESS_RATIO, 1e-9, "divider thickness is 0.9d");
  near(G.DIVIDER_CHAMFER_X, G.BALL_D * G.DIVIDER_CHAMFER_X_RATIO, 1e-9, "top corner chamfer is 0.35d");
  near(G.DIVIDER_CHAMFER_Y_SIZE, G.BALL_D * G.DIVIDER_CHAMFER_Y_RATIO, 1e-9, "top corner chamfer is 0.35d tall");
  near(G.DIVIDER_CHAMFER_Y, G.LANE_TOP_Y + G.DIVIDER_CHAMFER_Y_SIZE, 1e-9, "chamfer ends at shoulder y");
  assert.equal(G.DIVIDER_SEGMENTS.length, 5, "left side, left chamfer, flat top, right chamfer, right side");

  const s = G.DIVIDER_SEGMENTS;
  near(s[0][0], G.DIVIDER_LEFT, 1e-9, "left side upper x");
  near(s[0][2], G.DIVIDER_LEFT, 1e-9, "left side lower x");
  near(s[1][0], G.DIVIDER_LEFT, 1e-9, "left chamfer starts at left face");
  near(s[1][1], G.DIVIDER_CHAMFER_Y, 1e-9, "left chamfer starts at shoulder");
  near(s[1][2], G.DIVIDER_LEFT + G.DIVIDER_CHAMFER_X, 1e-9, "left chamfer top x");
  near(s[1][3], G.LANE_TOP_Y, 1e-9, "left chamfer top y");
  near(s[2][1], G.LANE_TOP_Y, 1e-9, "flat top y");
  near(s[2][3], G.LANE_TOP_Y, 1e-9, "flat top y");
  near(s[3][0], G.DIVIDER_RIGHT - G.DIVIDER_CHAMFER_X, 1e-9, "right chamfer top x");
  near(s[3][2], G.DIVIDER_RIGHT, 1e-9, "right chamfer meets right face");
  near(s[4][0], G.DIVIDER_RIGHT, 1e-9, "right side upper x");
  near(s[4][2], G.DIVIDER_RIGHT, 1e-9, "right side lower x");
  assert.ok(s[2][2] - s[2][0] > 0, "a positive flat top remains between the two chamfers");

  near(G.PLUNGE_X, (G.DIVIDER_RIGHT + G.LANE_RIGHT) / 2, 1e-9, "plunger centered in the free lane");
  assert.ok(G.PLUNGE_X - G.BALL_R > G.DIVIDER_RIGHT - 1e-9, "ball at rest clears the thick divider");
  assert.ok(G.PLUNGE_X + G.BALL_R < G.LANE_RIGHT + 1e-9, "ball at rest clears the outer lane wall");
  near(G.GAPS[11].x2, G.DIVIDER_LEFT, 1e-9, "bottom gap 12 keeps its boundary at the divider's left face");
});

test("bottom plates hang below the bottom pegs: thickness PEG_R, tip 1 PEG_DIAMETER from the peg center", () => {
  assert.equal(G.BOTTOM_PLATE_THICKNESS, G.PEG_R);
  assert.equal(G.BOTTOM_PLATE_SEGMENTS.length, G.PEGS.length * 3,
    "each plate has a left side, a bottom edge, and a right side");
  for (let i = 0; i < G.PEGS.length; i++) {
    const p = G.PEGS[i];
    const segs = G.BOTTOM_PLATE_SEGMENTS.slice(i * 3, i * 3 + 3);
    const half = G.PEG_R / 2;
    near(segs[0][0], p.x - half, 1e-9, "plate left side x");
    near(segs[0][2], p.x - half, 1e-9, "plate left side stays vertical");
    near(segs[2][0], p.x + half, 1e-9, "plate right side x");
    near(segs[2][2], p.x + half, 1e-9, "plate right side stays vertical");
    near(segs[0][1], p.y + G.PEG_R, 1e-9, "plate starts at the peg bottom");
    near(segs[0][3], p.y + G.PEG_DIAMETER, 1e-9, "plate tip sits one PEG_DIAMETER below peg center");
    near(segs[1][0], p.x - half, 1e-9, "plate bottom edge left");
    near(segs[1][2], p.x + half, 1e-9, "plate bottom edge right");
    near(segs[1][2] - segs[1][0], G.PEG_R, 1e-9, "plate thickness equals PEG_R");
    near((segs[1][1] + segs[1][3]) / 2, p.y + G.PEG_DIAMETER, 1e-9, "plate bottom edge y");
    near((segs[1][1] + segs[1][3]) / 2 - p.y, G.PEG_DIAMETER, 1e-9, "plate end is one PEG_DIAMETER from peg center");
    for (const seg of segs) near(seg[4], G.WALL_E, 1e-12, "plate carries wall restitution");
  }
});

test("bottom plate sides and tips collide with the ball and reflect its velocity", () => {
  for (let i = 0; i < G.PEGS.length; i++) {
    const p = G.PEGS[i];
    const left = G.BOTTOM_PLATE_SEGMENTS[i * 3];
    const tip = G.BOTTOM_PLATE_SEGMENTS[i * 3 + 1];
    const b = {
      x: left[0] - G.BALL_R + 0.05,
      y: (left[1] + left[3]) / 2,
      vx: 120, vy: 0, r: G.BALL_R,
    };
    assert.ok(G.collideSegment(b, left[0], left[1], left[2], left[3], left[4], 0, null),
      "left plate side collides at peg " + i);
    assert.ok(b.vx < 0, "left plate side reflects horizontal speed");

    const c = {
      x: p.x,
      y: tip[1] - G.BALL_R + 0.05,
      vx: 0, vy: 120, r: G.BALL_R,
    };
    assert.ok(G.collideSegment(c, tip[0], tip[1], tip[2], tip[3], tip[4], 0, null),
      "plate bottom edge collides at peg " + i);
    assert.ok(c.vy < 0, "plate bottom edge reflects vertical speed");
  }
});

/* --------------------------------------------------------------- collisions */

test("every separator circle on both rows collides: a ball just inside its surface is pushed out and reflected", () => {
  for (const p of G.ALL_PEGS) {
    const rr = G.BALL_R + p.r;
    const b = {
      x: p.x,
      y: p.y - (rr - 0.05),
      vx: 0,
      vy: 120,
      r: G.BALL_R,
    };
    const hit = G.collideCircle(b, p, 0.36, 0);
    assert.ok(hit, p.row + " peg " + p.index + " must collide");
    near(b.y, p.y - (rr + 0.25), 1e-9, "penetration is pushed out");
    assert.ok(b.vy < 0, "normal velocity is reflected");
  }
});

test("a centered vertical drop onto a separator topples off and reaches a gap", () => {
  for (const row of [{ name: "bottom", pegs: G.PEGS, adjacent: true }, { name: "top", pegs: G.TOP_PEGS, adjacent: false }]) {
    for (const pegIndex of [0, 3, 5, 8, 10]) {
      const p = row.pegs[pegIndex];
      const s = G.createGame();
      s.phase = "flying";
      s.ball = {
        x: p.x,
        y: p.y - (G.BALL_R + p.r) - 0.3,
        vx: 0,
        vy: 90,
        r: G.BALL_R,
      };
      let frames = 0;
      while (s.phase === "flying" && frames < 60 * 20) {
        G.step(s, 1 / 60);
        frames++;
      }
      assert.equal(s.phase, "dropped", "should not balance forever on " + row.name + " peg " + pegIndex);
      if (row.adjacent) {
        assert.ok(s.dropGap === pegIndex || s.dropGap === pegIndex + 1,
          "should enter a gap adjacent to the bottom peg");
      }
    }
  }
});

test("ball cannot tunnel through a separator at normal impact speed", () => {
  for (const p of [G.TOP_PEGS[5], G.PEGS[5]]) {
    const s = G.createGame();
    s.phase = "flying";
    /* 底部隔圆正上方 43 px 处已有上一排隔圆；从 11 px 处落下，
       才是在不与上一排重叠的前提下直接撞击该隔圆。 */
    const dropHeight = p.row === "bottom" ? 11 : 45;
    s.ball = {
      x: p.x,
      y: p.y - dropHeight,
      vx: 0,
      vy: 900,
      r: G.BALL_R,
    };
    let touched = false;
    let dropped = false;
    for (let i = 0; i < 60 * 15; i++) {
      G.step(s, 1 / 60);
      if (s.pegFlash[p.flashIndex] > 0) touched = true;
      if (s.phase === "dropped") {
        dropped = true;
        break;
      }
    }
    assert.ok(touched, p.row + " impact should register a peg collision");
    assert.ok(dropped, "ball should eventually pass through a gap after hitting the " + p.row + " row");
  }
});

test("a ball dropped through an upper gap is deflected by the lattice and still reaches a bottom gap", () => {
  const gapIndex = 6;
  const s = G.createGame();
  s.phase = "flying";
  s.ball = {
    x: G.GAPS[gapIndex].cx,
    y: G.TOP_PEG_Y - 20,
    vx: 0,
    vy: 120,
    r: G.BALL_R,
  };
  let frames = 0;
  let hitInterior = false;
  while (s.phase === "flying" && frames < 60 * 20) {
    G.step(s, 1 / 60);
    frames++;
    if (!hitInterior) {
      for (let r = 1; r < G.PEG_ROWS.length - 1; r++) {
        const row = G.PEG_ROWS[r];
        for (const p of row) {
          if (s.pegFlash[p.flashIndex] > 0) {
            hitInterior = true;
            break;
          }
        }
        if (hitInterior) break;
      }
    }
  }
  assert.equal(s.phase, "dropped", "the lattice must not trap a vertically dropped ball");
  assert.ok(hitInterior, "the interior lattice should deflect the falling ball");
  assert.ok(s.dropGap >= 0 && s.dropGap < 12, "ball reaches some bottom gap");
});

/* ------------------------------------------------------------------- flow */

test("charge is accumulated while held and capped", () => {
  const s = G.createGame();
  assert.equal(G.armPlunger(s), true);
  stepN(s, 0.5);
  near(s.plunger.charge, 0.5, 0.02, "half-second charge");
  stepN(s, 3);
  near(s.plunger.charge, G.MAX_CHARGE_SECONDS, 1e-9, "charge cap");
  assert.equal(s.phase, "ready");
});

test("release launches upward with the expected speed and clears the charge", () => {
  const s = G.createGame();
  G.armPlunger(s);
  stepN(s, 0.55);
  const charge = s.plunger.charge;
  assert.equal(G.releasePlunger(s), true);
  assert.equal(s.phase, "flying");
  assert.equal(s.plunger.held, false);
  assert.equal(s.plunger.charge, 0);
  assert.equal(G.releasePlunger(s), false, "second release must be a no-op");
  const expected = -(G.LAUNCH_BASE_SPEED + G.LAUNCH_POWER_SPEED * Math.min(1, charge / G.FULL_CHARGE_SECONDS));
  near(s.ball.vy, expected, 1e-9, "launch velocity");
  assert.equal(s.ball.x, G.PLUNGE_X);
  assert.equal(s.ball.y, G.PLUNGE_Y);
});

test("weak launch returns to the lane and can be launched again (not a drop)", () => {
  const { s } = playPower(0.1, 10);
  assert.equal(s.phase, "ready");
  assert.equal(s.dropGap, -1);
  assert.match(s.msg, /力度不足/);
  assert.equal(s.plunger.held, false);
  assert.equal(s.plunger.charge, 0);
  assert.equal(G.armPlunger(s), true);
  assert.equal(G.releasePlunger(s), true, "can retry after a lane return");
});

test("full charge follows launch -> top guide -> fall -> bottom gap", () => {
  const { s, t, minY } = playPower(1, 20);
  assert.equal(s.phase, "dropped", "must finish in the dropped phase");
  assert.ok(t < 12, "drop should happen in a reasonable time, took " + t.toFixed(2) + "s");
  assert.ok(minY < 96, "ball must climb above the lane divider");
  assert.ok(s.dropGap >= 0 && s.dropGap < 12, "drop gap index in range");
  const g = G.GAPS[s.dropGap];
  assert.ok(s.dropX >= g.x1 && s.dropX <= g.x2, "drop x lies over the recorded gap");
  near(s.ball.x, g.cx, 1e-9, "ball rests exactly at the lower ring center x");
  near(s.ball.y, G.BOTTOM_GAP_RING_Y, 1e-9, "ball rests exactly at the lower ring center y");
  near(s.dropX, g.cx, 1e-9, "recorded drop x is the gap center");
  assert.equal(s.seatGap, -1, "seat target is cleared after capture");
  assert.equal(s.ball.vx, 0);
  assert.equal(s.ball.vy, 0);
});

test("after entering a bottom gap the ball keeps moving and settles exactly at that gap's ring center", () => {
  const s = G.createGame();
  s.plunger.charge = G.FULL_CHARGE_SECONDS;
  s.plunger.held = true;
  assert.equal(G.releasePlunger(s), true);
  let entry = null;
  let seatedFrames = 0;
  for (let i = 0; i < 60 * 20 && s.phase === "flying"; i++) {
    G.step(s, 1 / 60);
    if (s.phase === "flying" && s.seatGap >= 0) {
      seatedFrames++;
      if (!entry) entry = { gap: s.seatGap, x: s.ball.x, y: s.ball.y };
    }
  }
  assert.ok(entry, "ball enters a bottom gap and is seated before finishing");
  assert.ok(seatedFrames >= 2, "ball keeps moving for several frames after entering the gap");
  assert.equal(s.phase, "dropped");
  assert.equal(s.dropGap, entry.gap, "the gap entered is kept while seating");
  assert.equal(s.dropGap, G.gapAtX(entry.x), "final gap matches gapAtX at the entry x");
  const g = G.GAPS[s.dropGap];
  assert.ok(s.ball.y > entry.y + 5, "ball travels further down toward the lower ring center");
  near(s.ball.x, g.cx, 1e-9, "ball center coincides with the lower ring center x");
  near(s.ball.y, G.BOTTOM_GAP_RING_Y, 1e-9, "ball center coincides with the lower ring center y");
  assert.equal(s.ball.vx, 0, "ball is at rest horizontally");
  assert.equal(s.ball.vy, 0, "ball is at rest vertically");
  assert.equal(s.seatGap, -1, "seat target is cleared after capture");
  const settled = { dropGap: s.dropGap, score: s.score, totalScore: s.totalScore, x: s.ball.x, y: s.ball.y };
  G.step(s, 1 / 60);
  G.step(s, 1 / 60);
  assert.equal(s.phase, "dropped", "settled ball stays dropped");
  assert.equal(s.score, settled.score, "extra steps do not score the drop again");
  assert.equal(s.totalScore, settled.totalScore, "extra steps do not change the total again");
  assert.equal(s.dropGap, settled.dropGap);
  near(s.ball.x, settled.x, 1e-12, "settled ball stays put on x");
  near(s.ball.y, settled.y, 1e-12, "settled ball stays put on y");
});

test("charging is only accepted before launch; after drop a new press resets and charges", () => {
  const s = G.createGame();
  s.plunger.charge = 1.0;
  s.plunger.held = true;
  G.releasePlunger(s);
  assert.equal(s.phase, "flying");
  assert.equal(G.armPlunger(s), false, "cannot re-arm while flying");
  stepN(s, 0.15);
  near(s.plunger.charge, 0, 1e-12, "charge stays zero during flight");

  const done = playPower(0.7, 20).s;
  assert.equal(done.phase, "dropped");
  assert.equal(G.armPlunger(done), true, "a press after a drop resets to ready");
  assert.equal(done.phase, "ready");
  assert.equal(done.ball, null);
  assert.equal(done.dropGap, -1);
  assert.equal(done.plunger.held, true);
  stepN(done, 0.3);
  near(done.plunger.charge, 0.3, 0.02, "new round can charge");
});

test("resetRound clears the round without leaving stale flight state", () => {
  const s = playPower(0.9, 20).s;
  assert.equal(s.phase, "dropped");
  G.resetRound(s, "", false);
  assert.equal(s.phase, "ready");
  assert.equal(s.ball, null);
  assert.equal(s.dropGap, -1);
  assert.equal(s.msg, "");
  assert.equal(s.plunger.held, false);
  assert.equal(s.plunger.charge, 0);
  stepN(s, 1);
  assert.equal(s.phase, "ready");
  assert.equal(s.ball, null);

  const mid = G.createGame();
  mid.plunger.charge = G.FULL_CHARGE_SECONDS;
  mid.plunger.held = true;
  G.releasePlunger(mid);
  for (let i = 0; i < 60 * 20 && !(mid.phase === "flying" && mid.seatGap >= 0); i++) G.step(mid, 1 / 60);
  assert.equal(mid.phase, "flying", "still settling before reset");
  assert.ok(mid.seatGap >= 0, "seatGap is active before reset");
  G.resetRound(mid, "", false);
  assert.equal(mid.phase, "ready");
  assert.equal(mid.seatGap, -1, "resetRound clears an active seat target");
  assert.equal(mid.ball, null);
});

test("1% charge sweep: all 12 bottom gaps are reached with balanced charge-bin counts", () => {
  const droppedGaps = new Set();
  const bottomGapCounts = new Array(12).fill(0);
  const topGapCounts = new Array(12).fill(0);
  let edgeTopBins = 0;
  let edgeStayedAtEdge = 0;
  let launched = 0;
  let maxDropTime = 0;
  for (let i = 0; i <= 100; i++) {
    const power = i / 100;
    const { s, t, topGap } = playPower(power, 30, 1 / 60);
    launched++;
    assert.notEqual(s.phase, "flying", "a launch at power " + power + " must finish");
    assert.ok(s.phase === "dropped" || s.phase === "ready",
      "unexpected phase at power " + power + ": " + s.phase + " / " + s.msg);
    if (s.phase === "ready") {
      assert.match(s.msg, /力度不足/, "only a weak launch may return to the lane at power " + power);
    }
    if (s.phase === "dropped") {
      assert.ok(s.dropGap >= 0 && s.dropGap < 12);
      const g = G.GAPS[s.dropGap];
      assert.ok(s.dropX >= g.x1 && s.dropX <= g.x2);
      near(s.ball.x, g.cx, 1e-9, "dropped ball center x equals its gap center");
      near(s.ball.y, G.BOTTOM_GAP_RING_Y, 1e-9, "dropped ball center y equals the lower ring center");
      assert.equal(s.ball.vx, 0, "dropped ball has no horizontal velocity");
      assert.equal(s.ball.vy, 0, "dropped ball has no vertical velocity");
      assert.equal(s.seatGap, -1, "seat target cleared after settling at " + power);
      droppedGaps.add(s.dropGap);
      bottomGapCounts[s.dropGap]++;
      maxDropTime = Math.max(maxDropTime, t);
      assert.ok(topGap >= 0 && topGap < 12, "successful drop at " + power + " should pass an upper gap");
      topGapCounts[topGap]++;
      if (topGap === 0 || topGap === 11) {
        edgeTopBins++;
        if (s.dropGap === 0 || s.dropGap === 11) edgeStayedAtEdge++;
      }
    }
  }
  assert.ok(launched === 101);
  assert.equal(droppedGaps.size, 12,
    "the 1% grid should reach all 12 bottom gaps, got " + [...droppedGaps].sort((a, b) => a - b).join(","));
  assert.ok(maxDropTime < 10, "no strong launch should take over 10s to land, slowest " + maxDropTime.toFixed(2) + "s");
  assert.deepEqual(Array.from(bottomGapCounts), [4, 5, 5, 7, 6, 5, 7, 6, 5, 7, 7, 5],
    "expected tuned bottom-gap counts at the 101 integer charge levels");
  assert.ok(bottomGapCounts.every((count) => count > 0), "every bottom gap must have at least one charge level");
  const bottomMean = bottomGapCounts.reduce((a, b) => a + b, 0) / 12;
  const bottomSd = Math.sqrt(bottomGapCounts.reduce((a, n) => a + (n - bottomMean) ** 2, 0) / 12);
  const bottomRange = Math.max(...bottomGapCounts) - Math.min(...bottomGapCounts);
  assert.ok(bottomRange <= 3, "bottom charge-bin count range should be at most 3, got " + bottomRange);
  assert.ok(bottomSd <= 1.05, "bottom charge-bin count standard deviation should be <= 1.05, got " + bottomSd.toFixed(3));
  assert.ok(Math.min(...bottomGapCounts) >= 4, "each bottom gap should receive at least four charge levels");

  assert.deepEqual(Array.from(topGapCounts), [3, 4, 7, 4, 6, 6, 5, 8, 8, 6, 6, 6],
    "expected 11-row upper-gap counts at 1% charge bins");
  assert.ok(topGapCounts[11] >= 5, "gap 12 should receive at least five 1% charge bins, got " + topGapCounts[11]);
  const mean = topGapCounts.reduce((a, b) => a + b, 0) / 12;
  const sd = Math.sqrt(topGapCounts.reduce((a, n) => a + (n - mean) ** 2, 0) / 12);
  const range = Math.max(...topGapCounts) - Math.min(...topGapCounts);
  assert.ok(range <= 5, "upper-gap charge-bin count range should be at most 5, got " + range);
  assert.ok(sd < 1.6, "upper-gap charge-bin count standard deviation should be < 1.6, got " + sd.toFixed(2));
  assert.ok(edgeTopBins >= 8, "outer top gaps should have enough charge bins to test edge diffusion");
  assert.ok(edgeStayedAtEdge / edgeTopBins <= 0.35,
    "outer top gaps should mostly diffuse inward, got " + edgeStayedAtEdge + "/" + edgeTopBins + " still at an outer bottom gap");
});

test("shorter-lane launch tuning: 31% returns to the lane, 32% enters and drops", () => {
  const low = playPower(0.31, 10, 1 / 60);
  assert.equal(low.s.phase, "ready");
  assert.match(low.s.msg, /力度不足/);
  assert.equal(low.s.dropGap, -1);
  const first = playPower(0.32, 20, 1 / 60);
  assert.equal(first.s.phase, "dropped");
  assert.ok(first.topGap >= 0 && first.topGap < 12);
  assert.ok(first.t < 10);
});

test("odd-row edge pegs redirect wall-side pockets inward instead of stalling the ball", () => {
  for (const pct of [72, 76, 93]) {
    const { s, t } = playPower(pct / 100, 20, 1 / 60);
    assert.equal(s.phase, "dropped", pct + "% should not stall in an edge-wall pocket");
    assert.ok(s.dropGap >= 0 && s.dropGap < 12);
    assert.ok(t < 10);
  }
});

test("random falls through the top gaps never tunnel through the lattice or stay stuck", () => {
  const rand = mulberry32(20261224);
  let drops = 0;
  const trials = 80;
  const startHalfRange = G.GAP_WIDTH / 2 - G.BALL_R - 0.4;
  for (let trial = 0; trial < trials; trial++) {
    const topGap = Math.floor(rand() * G.GAP_COUNT);
    const gapCenter = G.GAPS[topGap].cx;
    const s = G.createGame();
    s.phase = "flying";
    s.ball = {
      x: gapCenter + (rand() * 2 - 1) * startHalfRange,
      y: G.TOP_PEG_Y - G.BALL_R - 12 - rand() * 20,
      vx: (rand() - 0.5) * 240,
      vy: 20 + rand() * 100,
      r: G.BALL_R,
    };
    let frames = 0;
    while (s.phase === "flying" && frames < 60 * 35) {
      G.step(s, 1 / 60);
      frames++;
      if (s.phase === "flying" && s.ball) {
        if (frames % 4 === 0) {
          for (const p of G.ALL_PEGS) {
            const d = Math.hypot(s.ball.x - p.x, s.ball.y - p.y);
            const minD = G.BALL_R + p.r - 0.6;
            if (d < minD) {
              assert.fail("ball overlaps peg, trial " + trial + " row " + p.rowIndex + " index " + p.index + " d=" + d);
            }
          }
        }
        assert.ok(s.ball.x >= G.TABLE_LEFT + G.BALL_R - 0.6,
          "ball escaped through the left wall, trial " + trial);
        if (s.ball.y > G.DIVIDER_CHAMFER_Y + G.BALL_R) {
          /* 隔墙上方的出口区/倒角上方没有 x=310 的直壁，只在下半段检查。 */
          assert.ok(s.ball.x <= G.TABLE_RIGHT - G.BALL_R + 0.6,
            "ball penetrated the thick divider wall, trial " + trial + " x=" + s.ball.x + " y=" + s.ball.y);
        }
      }
    }
    assert.equal(s.phase, "dropped", "random fall " + trial + " got stuck");
    if (s.phase === "dropped") {
      assert.ok(s.dropGap >= 0 && s.dropGap < 12);
      const g = G.GAPS[s.dropGap];
      assert.ok(s.dropX >= g.x1 && s.dropX <= g.x2, "random drop not above its gap");
      drops++;
    }
  }
  assert.equal(drops, trials);
});

test("variable frame times remain stable (20 ms, 33 ms, 50 ms steps)", () => {
  for (const dt of [0.02, 0.033, 0.05]) {
    const { s } = playPower(0.5, 30, dt);
    assert.equal(s.phase, "dropped", "dt=" + dt);
    assert.ok(s.dropGap >= 0 && s.dropGap < 12);
  }
});

test("cancelCharge clears held charge without launching", () => {
  const s = G.createGame();
  G.armPlunger(s);
  stepN(s, 0.6);
  G.cancelCharge(s, "蓄力已取消");
  assert.equal(s.plunger.held, false);
  assert.equal(s.plunger.charge, 0);
  assert.equal(s.phase, "ready");
  assert.equal(s.msg, "蓄力已取消");
  assert.equal(G.releasePlunger(s), false);
});

if (failures.length) {
  console.error("\n" + failures.length + " test(s) failed: " + failures.join("; "));
  process.exitCode = 1;
} else {
  console.log("\nAll " + passed + " physics tests passed.");
}

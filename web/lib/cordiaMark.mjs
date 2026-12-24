// The Cordia mark's infinity shape (not the small book), measured from the logo's own path (the brand's master SVG, 2048 units
// wide, which is not in this repo), so it can move and still come back to the exact mark.
// LINE: the band's centre line from its thick open end, over the left loop, across, round the right loop and back to the other
// open end: [x, y, distance to the edge on one side, on the other]. START and END: the two rounded ends' own outlines, as
// offsets from the first and last centre point.
export const LINE = [
  [340, 940, 127, 128], [327, 918, 123, 128], [311, 897, 123, 126], [296, 876, 121, 123], [282, 855, 120, 121], [268, 833, 119, 119],
  [255, 811, 118, 118], [241, 789, 115, 116], [228, 767, 114, 114], [215, 745, 112, 112], [202, 722, 110, 111], [190, 700, 109, 109],
  [178, 677, 107, 108], [167, 654, 106, 107], [156, 630, 105, 106], [146, 606, 104, 105], [136, 582, 103, 104], [128, 558, 103, 103],
  [120, 534, 101, 103], [113, 509, 101, 103], [108, 483, 101, 103], [104, 458, 100, 102], [103, 432, 99, 103], [104, 406, 100, 102], [108, 381, 99, 103],
  [116, 356, 99, 104], [127, 333, 98, 104], [143, 313, 96, 103], [163, 297, 93, 99], [185, 284, 89, 93], [209, 274, 84, 89], [234, 268, 79, 82],
  [259, 265, 75, 78], [285, 265, 71, 76], [311, 269, 69, 72], [336, 275, 68, 70], [360, 282, 67, 69], [384, 292, 67, 68], [408, 303, 67, 68],
  [431, 314, 66, 67], [454, 326, 66, 67], [476, 339, 66, 67], [499, 352, 66, 67], [521, 365, 67, 67], [542, 379, 67, 67], [564, 393, 67, 67],
  [586, 407, 68, 68], [607, 421, 68, 68], [629, 436, 68, 68], [650, 450, 68, 69], [671, 465, 69, 69], [693, 479, 69, 69], [714, 494, 69, 69],
  [735, 509, 69, 69], [756, 524, 70, 70], [777, 538, 70, 70], [798, 553, 70, 70], [819, 568, 70, 70], [840, 583, 71, 71], [862, 598, 71, 71],
  [883, 613, 71, 71], [904, 628, 72, 72], [925, 643, 72, 72], [946, 657, 73, 73], [967, 672, 74, 74], [988, 687, 75, 75], [1009, 702, 76, 76],
  [1030, 717, 77, 77], [1051, 731, 79, 78], [1073, 746, 80, 79], [1094, 761, 81, 81], [1115, 776, 82, 82], [1136, 790, 83, 83], [1158, 805, 84, 84],
  [1179, 819, 85, 85], [1201, 833, 86, 86], [1222, 847, 88, 87], [1244, 860, 89, 88], [1267, 874, 90, 90], [1289, 887, 92, 91], [1311, 900, 94, 93],
  [1334, 912, 95, 95], [1356, 924, 97, 97], [1379, 936, 99, 98], [1402, 948, 101, 100], [1426, 959, 103, 102], [1449, 969, 105, 104],
  [1473, 979, 107, 106], [1497, 988, 109, 107], [1522, 995, 111, 109], [1547, 1001, 113, 111], [1573, 1005, 115, 111], [1598, 1006, 115, 112],
  [1624, 1004, 117, 112], [1649, 997, 116, 111], [1673, 987, 112, 108], [1695, 973, 107, 104], [1715, 957, 101, 99], [1733, 939, 96, 93],
  [1750, 920, 91, 89], [1766, 899, 87, 85], [1780, 878, 84, 82], [1794, 856, 80, 79], [1805, 833, 77, 76], [1816, 810, 74, 73], [1827, 786, 72, 71],
  [1836, 762, 69, 68], [1844, 737, 66, 66], [1852, 713, 65, 63], [1859, 688, 63, 62], [1865, 663, 62, 60], [1869, 637, 60, 59], [1873, 612, 60, 58],
  [1875, 586, 60, 58], [1876, 560, 59, 58], [1875, 535, 60, 58], [1873, 509, 63, 60], [1868, 484, 66, 62], [1860, 459, 69, 64], [1848, 436, 73, 68],
  [1833, 416, 76, 70], [1813, 399, 77, 70], [1790, 387, 77, 69], [1765, 380, 73, 69], [1740, 378, 70, 67], [1714, 379, 69, 65], [1689, 383, 67, 64],
  [1664, 389, 65, 63], [1639, 397, 64, 62], [1615, 407, 62, 61], [1592, 418, 62, 61], [1569, 429, 61, 60], [1546, 442, 61, 61], [1524, 454, 61, 61],
  [1501, 467, 61, 61], [1479, 481, 61, 61], [1458, 495, 61, 61], [1436, 509, 61, 61], [1414, 523, 61, 61], [1393, 537, 61, 61], [1371, 552, 61, 61],
  [1350, 566, 61, 61], [1329, 581, 61, 61], [1308, 596, 61, 62], [1287, 611, 61, 61], [1267, 627, 62, 62], [1246, 642, 62, 62], [1225, 657, 63, 63],
  [1204, 673, 64, 63], [1184, 688, 64, 64], [1164, 704, 65, 65], [1143, 720, 65, 65], [1123, 736, 66, 66], [1103, 752, 67, 67], [1082, 768, 67, 67],
  [1062, 784, 68, 68], [1042, 800, 69, 69], [1022, 816, 69, 69], [1001, 832, 70, 70], [981, 848, 70, 70], [961, 864, 71, 71], [941, 880, 72, 72],
  [921, 896, 73, 72], [901, 912, 73, 73], [881, 929, 75, 74], [861, 946, 75, 76], [841, 962, 77, 77], [822, 979, 78, 78], [802, 995, 79, 80],
  [782, 1012, 81, 81], [762, 1029, 82, 82], [743, 1045, 83, 83], [723, 1062, 85, 85], [703, 1078, 86, 86], [683, 1095, 88, 88], [664, 1112, 89, 89],
  [644, 1129, 91, 90], [625, 1146, 94, 91], [607, 1164, 98, 91], [589, 1183, 101, 89], [570, 1200, 102, 90],
];
export const START = [
  [-103, 78], [-93, 95], [-81, 114], [-70, 126], [-45, 138], [-26, 140], [-7, 141], [9, 141], [25, 138], [40, 132], [62, 121], [76, 112], [91, 99],
  [105, 84], [115, 71], [119, 54], [122, 37], [124, 19], [127, -4], [127, -30], [122, -46], [111, -61],
];
export const END = [
  [-77, -68], [-92, -57], [-106, -40], [-115, -24], [-119, -8], [-122, 12], [-116, 32], [-109, 46], [-96, 63], [-81, 77], [-65, 87], [-47, 89],
  [-18, 90], [11, 89], [28, 87], [51, 75],
];

const LAST = LINE.length - 1;
// Where the band passes over itself, as places from 0 to 1: the two far-apart points of the line that lie closest together.
export const CROSSINGS = (() => {
  let best = [Infinity, 0, 0];
  for (let a = 0; a < LAST; a += 1) for (let b = a + 30; b < LAST - 5; b += 1) {
    const apart = Math.hypot(LINE[a][0] - LINE[b][0], LINE[a][1] - LINE[b][1]);
    if (apart < best[0]) best = [apart, a / LAST, b / LAST];
  }
  return best.slice(1);
})();
const BEND = 9; // points either side that a bend is measured over
// How sharply the line turns at a point: 1 / the radius of the circle through it and its neighbours, signed by the side it turns to.
function bendAt(index) {
  const [[ax, ay], [bx, by], [cx, cy]] = [Math.max(0, index - BEND), index, Math.min(LAST, index + BEND)].map(at => LINE[at]);
  const sides = Math.hypot(bx - ax, by - ay) * Math.hypot(cx - bx, cy - by) * Math.hypot(cx - ax, cy - ay);
  return sides ? (2 * ((bx - ax) * (cy - by) - (by - ay) * (cx - bx))) / sides : 0;
}
// The inside of a bend has less room, so it follows a change of width less the sharper the bend: the edge never folds over itself.
const room = value => 1 - 0.85 * Math.min(1, Math.max(0, value * 1.6));

// Each centre point with the direction across the band there, worked out once.
const POINTS = LINE.map(([x, y, left, right], index) => {
  const [fromX, fromY] = LINE[Math.max(0, index - 1)];
  const [toX, toY] = LINE[Math.min(LAST, index + 1)];
  const length = Math.hypot(toX - fromX, toY - fromY) || 1;
  const bend = bendAt(index);
  return { x, y, left, right, leftRoom: room(bend * left), rightRoom: room(-bend * right), acrossX: -(toY - fromY) / length, acrossY: (toX - fromX) / length };
});

export const pathOf = points => `M${points.map(([x, y]) => `${Math.round(x)} ${Math.round(y)}`).join('L')}`;

// The band's outline. widthAt(place), place from 0 (one open end) to 1 (the other): how thick it is there, 1 = as in the logo.
export function markOutline(widthAt = () => 1) {
  const left = [];
  const right = [];
  POINTS.forEach((point, index) => {
    const change = widthAt(index / LAST) - 1;
    const onLeft = point.left * (1 + change * point.leftRoom);
    const onRight = point.right * (1 + change * point.rightRoom);
    left.push([point.x + point.acrossX * onLeft, point.y + point.acrossY * onLeft]);
    right.push([point.x - point.acrossX * onRight, point.y - point.acrossY * onRight]);
  });
  const end = (offsets, { x, y }, width) => offsets.map(([dx, dy]) => [x + dx * width, y + dy * width]);
  return `${pathOf([...left, ...end(END, POINTS[LAST], widthAt(1)), ...right.reverse(), ...end(START, POINTS[0], widthAt(0))])}Z`;
}

// A line along the band, `side` of the way from its middle to its edge (-1 to 1), stopping short of both ends.
export const markLine = side => pathOf(POINTS.slice(6, -6).map(point => {
  const out = side < 0 ? point.right : point.left;
  return [point.x + point.acrossX * out * side, point.y + point.acrossY * out * side];
}));

const FULL = Math.PI * 2;
const THINK_SECONDS = 2.6; // one swell, end to end
// How thick the ribbon is at one place and moment, 1 = as in the logo: `talk` is how loud (0 to 1), `travel` how much of the
// thinking swell shows. The open ends move least, so the gap between them always stays open; where the strands cross they keep
// the logo's width, so their edges run straight through and it still reads as one strand over the other.
const calmAtCrossing = place => CROSSINGS.reduce((calm, at) => calm * (1 - Math.exp(-(((place - at) / 0.085) ** 2))), 1);
export const widthFor = (seconds, talk, travel) => {
  const swell = ((seconds / THINK_SECONDS) % 1) * 1.6 - 0.3; // starts and ends past the ends, so it never jumps
  return place => {
    const angle = place * FULL;
    const wave = (0.5 + 0.5 * Math.sin(angle * 4 + seconds * 3.2)) * (0.6 + 0.4 * Math.sin(angle * 2 - seconds * 1.9));
    const from = (place - swell) / 0.11;
    const inner = Math.min(1, Math.min(place, 1 - place) / 0.14);
    return 1 + (0.3 + 0.7 * inner) * calmAtCrossing(place) * (talk * (wave * 0.95 - 0.36) + travel * (0.8 * Math.exp(-from * from) - 0.32));
  };
};

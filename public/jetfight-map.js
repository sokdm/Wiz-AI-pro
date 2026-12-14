(function exposeMap(root, createMap) {
  const map = createMap();
  if (typeof module !== 'undefined' && module.exports) module.exports = map;
  else root.JETFIGHT_MAP = map;
})(globalThis, () => {
  const world = Object.freeze({ width: 2400, height: 900, floorY: 850 });
  const platforms = Object.freeze([
    { x: 0, y: world.floorY, width: world.width, height: 50, kind: 'floor' },
    { x: 80, y: 698, width: 390, height: 26, kind: 'platform' },
    { x: 550, y: 755, width: 390, height: 24, kind: 'platform' },
    { x: 610, y: 540, width: 410, height: 26, kind: 'platform' },
    { x: 1010, y: 408, width: 360, height: 26, kind: 'platform' },
    { x: 1040, y: 745, width: 380, height: 24, kind: 'platform' },
    { x: 1450, y: 645, width: 420, height: 26, kind: 'platform' },
    { x: 1760, y: 485, width: 500, height: 26, kind: 'platform' },
    { x: 1990, y: 755, width: 330, height: 24, kind: 'platform' },
    { x: 132, y: 500, width: 240, height: 22, kind: 'platform' }
  ].map(Object.freeze));
  const rechargeStations = Object.freeze([
    { x: 330, y: 668, radius: 64 },
    { x: 815, y: 510, radius: 62 },
    { x: 1215, y: 375, radius: 62 },
    { x: 1640, y: 615, radius: 62 },
    { x: 1998, y: 450, radius: 62 }
  ].map(Object.freeze));
  const spawns = Object.freeze(Array.from({ length: 12 }, (_, index) =>
    Object.freeze({ x: 110 + index * 198, y: world.floorY - 24 })
  ));
  return Object.freeze({ world, platforms, rechargeStations, spawns });
});

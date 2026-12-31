// Furniture kinds. Parts are [cx,cy,cz, sx,sy,sz, colour (0 main,1 c2,2 c3), shape b|c|s] as fractions of w/h/d.
// The item's front faces local +z.
const TP = [[.5, .96, .5, 1, .08, 1], [.04, .46, .06, .05, .92, .08, 1], [.96, .46, .06, .05, .92, .08, 1], [.04, .46, .94, .05, .92, .08, 1], [.96, .46, .94, .05, .92, .08, 1]];
const SOFA = [[.5, .24, .55, 1, .48, .9], [.5, .62, .1, 1, .76, .2], [.04, .42, .55, .08, .36, .9], [.96, .42, .55, .08, .36, .9], [.5, .53, .58, .84, .1, .8, 1]];

export const K = {
  sofa: { n: 'Sofa', w: 2.1, d: .9, h: .85, c: '#5d6b7d', c2: '#76859a', p: SOFA },
  armchair: { n: 'Armchair', w: .9, d: .9, h: .85, c: '#8a6f5a', c2: '#a08672', p: SOFA },
  bed: { n: 'Bed', w: 1.6, d: 2.05, h: 1, c: '#ece7df', c2: '#6e5440', c3: '#8aa6a3', p: [[.5, .12, .5, 1, .24, 1, 1], [.5, .33, .52, .96, .2, .94], [.5, .5, .02, 1, 1, .04, 1], [.3, .47, .12, .34, .1, .1], [.7, .47, .12, .34, .1, .1], [.5, .44, .66, .98, .06, .62, 2]] },
  table: { n: 'Dining table', w: 1.4, d: .8, h: .75, c: '#b08a62', c2: '#5a4634', p: TP },
  coffee: { n: 'Coffee table', w: 1.1, d: .6, h: .42, c: '#8a6446', c2: '#4a3a2c', p: TP },
  desk: { n: 'Desk', w: 1.2, d: .6, h: .75, c: '#e2ddd4', c2: '#3b3b3b', p: TP },
  chair: { n: 'Chair', w: .45, d: .5, h: .9, c: '#a0764f', c2: '#3b3b3b', p: [[.5, .5, .55, 1, .07, .9], [.5, .78, .08, 1, .45, .1], [.1, .25, .15, .08, .5, .08, 1], [.9, .25, .15, .08, .5, .08, 1], [.1, .25, .92, .08, .5, .08, 1], [.9, .25, .92, .08, .5, .08, 1]] },
  wardrobe: { n: 'Wardrobe', w: 1.8, d: .6, h: 2.1, c: '#efebe4', c2: '#9a948b', p: [[.5, .5, .5, 1, 1, 1], [.5, .5, 1, .006, .94, .01, 1], [.46, .5, 1, .01, .12, .02, 1], [.54, .5, 1, .01, .12, .02, 1]] },
  shelf: { n: 'Shelf', w: .8, d: .35, h: 1.8, c: '#c8a57a', p: [[.02, .5, .5, .04, 1, 1], [.98, .5, .5, .04, 1, 1], [.5, .015, .5, 1, .03, 1], [.5, .26, .5, 1, .03, 1], [.5, .5, .5, 1, .03, 1], [.5, .74, .5, 1, .03, 1], [.5, .985, .5, 1, .03, 1]] },
  tv: { n: 'TV + stand', w: 1.6, d: .4, h: 1.15, c: '#3b3835', c2: '#121314', p: [[.5, .2, .5, 1, .4, 1], [.5, .68, .45, .82, .52, .08, 1]] },
  kitchen: { n: 'Kitchen unit', w: 2.4, d: .6, h: .9, c: '#f4f4f2', c2: '#4d4f52', p: [[.5, .47, .52, 1, .94, .96], [.5, .97, .5, 1, .06, 1, 1]] },
  fridge: { n: 'Fridge', w: .6, d: .65, h: 1.85, c: '#e3e6e9', c2: '#9aa0a6', p: [[.5, .5, .5, 1, 1, 1], [.1, .62, 1, .03, .18, .04, 1]] },
  plant: { n: 'Plant', w: .5, d: .5, h: 1.1, c: '#4e8a4a', c2: '#b8693f', p: [[.5, .16, .5, .6, .32, .6, 1, 'c'], [.5, .62, .5, 1, .72, 1, 0, 's']] },
  rug: { n: 'Rug', w: 2, d: 1.4, h: .01, c: '#c4ad8f', p: [[.5, .5, .5, 1, 1, 1]] },
  box: { n: 'Box', w: .6, d: .6, h: .6, c: '#9aa3ad', p: [[.5, .5, .5, 1, 1, 1]] },
};

export const OP = { door: { type: 'door', w: .9, b: 0, top: 2.05 }, window: { type: 'window', w: 1.2, b: .9, top: 2.1 } };

export const HINT = {
  select: 'Drag things to move them, tap to edit.',
  wall: 'Drag to draw a wall. Ends snap to other walls.',
  door: 'Tap a wall to add a door.',
  window: 'Tap a wall to add a window.',
  light: 'Tap where the ceiling light goes.',
  calib: 'Drag along a wall whose real length you know.',
  measure: 'Drag to measure. Ends snap to walls and corners, Shift keeps it straight.',
};

// The trails that come with the app. A point is latitude, longitude and height in metres.
const from = (lat, lon, steps) => steps.reduce((points, [north, east, up]) => [...points, [points.at(-1)[0] + north / 1000, points.at(-1)[1] + east / 1000, points.at(-1)[2] + up]], [[lat, lon, 320]]);

export const trails = [
  { id: 'ridge-loop', name: 'Ridge loop', region: 'Upper valley', about: 'Along the ridge and back through the beech wood. Open to the wind.', points: from(50.41, 5.72, [[4, 6, 60], [5, 7, 80], [6, 4, 70], [5, -3, 20], [-4, -8, -60], [-7, -5, -90], [-9, -1, -80]]) },
  { id: 'old-mill', name: 'Old mill path', region: 'River side', about: 'Flat, along the river to the mill. Good for children.', points: from(50.38, 5.65, [[2, 9, 5], [1, 8, 0], [2, 9, 10], [1, 7, -5]]) },
  { id: 'heron-lake', name: 'Heron lake', region: 'Lower valley', about: 'Around the lake. Benches on the north side.', points: from(50.35, 5.8, [[6, 2, 10], [4, 7, 5], [-3, 8, 0], [-7, -4, -10], [0, -13, -5]]) },
  { id: 'fox-hill', name: 'Fox hill', region: 'Upper valley', about: 'Short and steep, with a wide view from the top.', points: from(50.44, 5.7, [[5, 1, 140], [4, 2, 160], [-9, -3, -300]]) },
  { id: 'quarry-steps', name: 'Quarry steps', region: 'River side', about: 'Up the 312 steps of the old quarry, then down through the ferns.', points: from(50.39, 5.61, [[3, 3, 120], [4, 1, 60], [-2, 6, -90], [-5, -10, -90]]) },
  { id: 'chapel-way', name: 'Chapel way', region: 'Lower valley', about: 'From the village to the chapel, past three farms.', points: from(50.33, 5.76, [[5, 5, 40], [6, 5, 50], [5, 6, 30]]) },
  { id: 'cafe-cote', name: 'Côte du café', region: 'River side', about: 'A morning walk. The café at the end opens at ten.', points: from(50.4, 5.67, [[3, -4, 45], [4, -5, 55], [2, -3, -20]]) },
  { id: 'long-traverse', name: 'Long traverse', region: 'High moor', about: 'A whole day over the moor. No water on the way and no signal after the second hut.', points: from(50.47, 5.9, [[9, 14, 90], [8, 16, 110], [9, 15, 40], [7, 17, -30], [8, 16, 60], [9, 14, -120], [8, 15, -80]]) },
];

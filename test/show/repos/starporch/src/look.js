const SIDES = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

// Where to look, in words.
export function lookAt({ height, direction }) {
  if (height < 0) return 'not up';
  const how = height > 60 ? 'high' : height > 25 ? 'halfway up' : 'low';
  return `${how} in the ${SIDES[Math.round(direction / 45) % 8]}`;
}

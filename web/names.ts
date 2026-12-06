// 桌名只能从这两张词表里各挑一个拼起来（不放自由文字）。只许在末尾追加，不删不改：老桌子的名字要一直认得出。
export const ADJECTIVES = [
  'Sneaky', 'Jolly', 'Frosty', 'Cozy', 'Sticky', 'Sparkly', 'Grumpy', 'Fuzzy', 'Tinsel', 'Midnight', 'Chaotic', 'Sleepy',
  'Shiny', 'Wobbly', 'Velvet', 'Peppermint', 'Gingerbread', 'Crafty', 'Merry', 'Rowdy', 'Snowy', 'Toasty', 'Cheeky', 'Golden',
] as const;

export const NOUNS = [
  'Mittens', 'Raccoons', 'Elves', 'Sweaters', 'Crew', 'Squad', 'Goblins', 'Penguins', 'Cousins', 'Roommates', 'Owls', 'Bandits',
  'Socks', 'Cocoa Club', 'Pinecones', 'Llamas', 'Pickles', 'Nutcrackers', 'Snowballs', 'Gremlins', 'Housemates', 'Neighbors', 'Foxes', 'Gang',
] as const;

/** 存进桌子记录的名字："<形容词> <名词>" */
export const tableName = (a: number, n: number): string => `${ADJECTIVES[a]} ${NOUNS[n]}`;

/** 桌子记录里的名字是不是两张词表拼出来的；不是就不显示（页面不显示任何自由文字） */
export function isTableName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const i = name.indexOf(' ');
  if (i < 0) return false;
  return (ADJECTIVES as readonly string[]).includes(name.slice(0, i)) && (NOUNS as readonly string[]).includes(name.slice(i + 1));
}

export const randomPick = (rand: () => number = Math.random): [number, number] => [Math.floor(rand() * ADJECTIVES.length), Math.floor(rand() * NOUNS.length)];
